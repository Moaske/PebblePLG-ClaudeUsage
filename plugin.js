'use strict';
// Claude Usage — your Claude plan usage (5-hour session and weekly limit) for watchfaces.
//
// Based on Core Devices' Claude plugin (github.com/coredevices/pebble-apps/tree/main/claude):
// the organization choice and request handling come from there; messaging is removed.
// The Pebble app only allows web sign-in for Core Devices' own plugins, so you paste your
// claude.ai sessionKey cookie in the settings page instead.
//
// Uses claude.ai's private, cookie-authenticated web API (the same one Settings > Usage uses),
// not the Anthropic API. It can change without notice.
//
// One source:
//   claude/usage  session, session_resets, session_severity,
//                 weekly,  weekly_resets,  weekly_severity
//                 (percentages 0-100, reset times as timestamps, severity as text, e.g. "normal")

var KEY = 'claude-usage.connection.v1';
var BLOCKED_KEY = 'claude-usage.blocked.v1';
var ORIGIN = 'https://claude.ai';
var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
var USAGE_TTL_MS = 5 * 60 * 1000;
// Limit kinds served, by the name they get as properties. Other kinds (other plans) are ignored.
var USAGE_KINDS = { session: 'session', weekly_all: 'weekly' };

function PluginError(code, message) {
  var error = new Error(message);
  error.code = code;
  return error;
}
function invalid(message) { return PluginError('INVALID_ARGS', message); }
function unavailable() {
  return PluginError('PLUGIN_UNAVAILABLE', 'Claude returned an unexpected response. Open claude.ai to check your sign-in.');
}
// Accepts the bare value, or "sessionKey=…" as copied from a cookie header, with stray quotes or spaces.
function cleanCookie(value) {
  if (typeof value !== 'string') return value;
  return value.trim().replace(/^sessionKey\s*=\s*/i, '').replace(/^["']|["']$/g, '').replace(/;.*$/, '').trim();
}
function validCookie(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 16384 && !/[\s;\x00-\x1f\x7f]/.test(value);
}
function isoToSec(value) {
  var ms = typeof value === 'string' ? Date.parse(value) : NaN;
  return isNaN(ms) ? null : Math.round(ms / 1000);
}

// ---------------------------------------------------------------- permission check

function permissions() { return (typeof Pebble !== 'undefined' && Pebble.permissions) || null; }
// { host, sure }: claude.ai not allowed (sure) or not reachable (not sure), or null when fine.
async function blockedHost(request) {
  var query = permissions();
  if (query) {
    return await query.query('Internet/claude.ai') !== 'granted' ? { host: 'claude.ai', sure: true } : null;
  }
  try { await request(ORIGIN + '/'); return null; } catch (_) { return { host: 'claude.ai', sure: false }; }
}
async function checkReach(storage, request) {
  var blocked = await blockedHost(request);
  try {
    if (blocked) storage.setItem(BLOCKED_KEY, JSON.stringify(blocked));
    else storage.removeItem(BLOCKED_KEY);
  } catch (_) {}
  return blocked;
}
function lastBlocked(storage) {
  try { return JSON.parse(storage.getItem(BLOCKED_KEY)) || null; } catch (_) { return null; }
}
function blockedMessage(blocked) {
  return 'Claude Usage doesn\'t have permission to connect to ' + blocked.host + '. Turn on "Connect to ' +
    blocked.host + '" in Claude Usage\'s Permissions' + (blocked.sure ? '.' : ', or check your internet connection.');
}

// ---------------------------------------------------------------- service

function createService(storage, fetch, now) {
  async function load() {
    var raw = await storage.getItem(KEY);
    return raw ? JSON.parse(raw) : null;
  }
  function save(state) { return storage.setItem(KEY, JSON.stringify(state)); }
  async function required() {
    var state = await load();
    if (!state) throw PluginError('AUTH_REQUIRED', 'Paste your claude.ai sessionKey in Claude Usage settings.');
    if (!UUID.test(state.org)) throw invalid('Choose an organization in Claude Usage settings.');
    return state;
  }
  function status(state) {
    return state ? { configured: true, organizations: state.organizations, organization: state.org || null } : { configured: false };
  }

  async function json(state, path) {
    var headers = { Cookie: 'sessionKey=' + state.cookie, Accept: 'application/json', Origin: ORIGIN, Referer: ORIGIN + '/' };
    if (state.org) headers.Cookie += '; lastActiveOrg=' + state.org;
    // Organization ids identify the user, so they stay out of the logs.
    var route = path.split('?')[0].replace(/\/organizations\/[^/]+/g, '/organizations/:id');
    var response;
    try {
      response = await fetch(ORIGIN + path, { method: 'GET', headers: headers });
    } catch (e) {
      console.error('Claude GET ' + route + ' failed: ' + String(e).split(path).join(route));
      var failure = PluginError('PLUGIN_UNAVAILABLE', 'Could not reach Claude. Check your internet connection.');
      failure.unreachable = true;
      if (e && e.name === 'NotAllowedError') failure.blocked = { host: 'claude.ai', sure: true };
      throw failure;
    }
    if (response.status < 200 || response.status >= 300) console.error('Claude GET ' + route + ': HTTP ' + response.status);
    if (response.status === 401) throw PluginError('AUTH_REQUIRED', 'Your claude.ai sessionKey expired or was signed out. Paste a new one in Claude Usage settings.');
    if (response.status === 403) throw PluginError('PERMISSION_DENIED', 'Claude blocked this request. Open claude.ai to check your sign-in or organization access.');
    if (response.status === 429) throw PluginError('RATE_LIMITED', 'Claude is rate limiting requests. Wait before trying again.');
    if (response.status === 404) throw PluginError('NOT_FOUND', 'Claude has no usage for this organization. Choose another one in settings.');
    if (response.status < 200 || response.status >= 300) throw PluginError('PLUGIN_UNAVAILABLE', 'Claude rejected the request (HTTP ' + response.status + ').');
    try { return await response.json(); } catch (_) { throw unavailable(); }
  }

  async function organizations(cookie) {
    var rows = await json({ cookie: cookie }, '/api/organizations');
    if (!Array.isArray(rows) || rows.length === 0) throw unavailable();
    return rows.map(function (row) {
      if (!row || !UUID.test(row.uuid)) throw unavailable();
      return { id: row.uuid, name: typeof row.name === 'string' ? row.name : row.uuid };
    });
  }

  // GET /api/organizations/{org}/usage?via=plan (seen November 27, 2026) returns limits[]
  // ({kind, percent, severity, resets_at}) plus older five_hour / seven_day blocks
  // ({utilization, resets_at}), which are used when limits[] is missing.
  async function usage(state) {
    var data = await json(state, '/api/organizations/' + state.org + '/usage?via=plan');
    if (!data || typeof data !== 'object') throw unavailable();
    var rows = Array.isArray(data.limits) ? data.limits.slice() : [];
    if (!rows.length) {
      if (data.five_hour) rows.push({ kind: 'session', percent: data.five_hour.utilization, resets_at: data.five_hour.resets_at });
      if (data.seven_day) rows.push({ kind: 'weekly_all', percent: data.seven_day.utilization, resets_at: data.seven_day.resets_at });
    }
    var properties = {};
    rows.forEach(function (row) {
      var name = row && USAGE_KINDS[row.kind];
      if (!name || properties[name] || typeof row.percent !== 'number' || isNaN(row.percent)) return;
      var percent = Math.max(0, Math.min(100, row.percent));
      properties[name] = { numericValue: { value: percent, unit: '%', min: 0, max: 100 },
        shortText: { text: Math.round(percent) + '%' } };
      var resets = isoToSec(row.resets_at);
      if (resets !== null) properties[name + '_resets'] = { timestamp: { value: resets } };
      if (typeof row.severity === 'string' && row.severity) {
        properties[name + '_severity'] = { shortText: { text: row.severity } };
      }
    });
    return { validUntilMs: now() + USAGE_TTL_MS, instances: [{ instanceId: 'claude', properties: properties }] };
  }

  // Short summary for the settings page, e.g. { session: '2%', weekly: '8%' }.
  function summary(result) {
    var p = result.instances[0].properties, out = {};
    Object.keys(USAGE_KINDS).forEach(function (kind) {
      var name = USAGE_KINDS[kind];
      if (p[name]) out[name] = { text: p[name].shortText.text, resets: p[name + '_resets'] ? p[name + '_resets'].timestamp.value : null };
    });
    return out;
  }

  async function config(message) {
    switch (message && message.type) {
      case 'status': return status(await load());
      case 'connect': {
        var cookie = cleanCookie(message.session_key);
        if (!validCookie(cookie)) throw invalid('That doesn\'t look like a sessionKey. Copy the whole Value of the sessionKey cookie.');
        var orgs = await organizations(cookie);
        // Keep the chosen organization when a new sessionKey for the same account still has it.
        var previous = await load();
        var keep = previous && orgs.some(function (org) { return org.id === previous.org; }) ? previous.org : null;
        var state = { cookie: cookie, organizations: orgs, org: keep || (orgs.length === 1 ? orgs[0].id : null) };
        await save(state);
        return status(state);
      }
      case 'organization': {
        var current = await load();
        if (!current) throw PluginError('AUTH_REQUIRED', 'Paste your sessionKey first.');
        var list = await organizations(current.cookie);
        if (!list.some(function (org) { return org.id === message.id; })) throw invalid('Choose one of your Claude organizations.');
        current.org = message.id;
        current.organizations = list;
        await save(current);
        return status(current);
      }
      case 'usage': return { usage: summary(await usage(await required())) };
      case 'disconnect': await storage.removeItem(KEY); return status(null);
      default: throw invalid('Unknown settings request.');
    }
  }

  async function source(request) {
    if (!request || request.category !== 'claude' || request.item !== 'usage') {
      throw invalid('Claude Usage has no source ' + (request && request.category) + '/' + (request && request.item) + '.');
    }
    return usage(await required());
  }

  return { config: config, source: source };
}

// ---------------------------------------------------------------- handlers

function safeError(error) {
  console.error('Claude Usage request failed: ' + (error && error.code ? error.code + ': ' + error.message : error && error.name || error));
  return error && error.code ? { code: error.code, message: error.message } :
    { code: 'PLUGIN_UNAVAILABLE', message: 'Claude Usage request failed.' };
}
function withBlockedHost(error, safe) {
  if (!error || !error.unreachable) return safe;
  var blocked = error.blocked || null;
  try {
    if (!blocked) blocked = lastBlocked(localStorage);
    checkReach(localStorage, fetch).catch(function () {});
  } catch (_) {}
  return blocked ? { code: safe.code, message: blockedMessage(blocked) } : safe;
}

var service = createService(Pebble.secureStorage, fetch, Date.now);
Pebble.registerSourceHandler(function (request, response) {
  service.source(request).then(response.data, function (error) {
    var e = withBlockedHost(error, safeError(error)); response.error(e.code, e.message);
  });
});
Pebble.registerConfigHandler(function (message, respond) {
  if (message && message.type === 'reach') {
    Promise.resolve().then(function () { return checkReach(localStorage, fetch); })
      .catch(function () { return null; }).then(function (blocked) { respond({ blocked: blocked }); });
    return;
  }
  service.config(message).then(respond, function (error) { respond({ error: safeError(error).message }); });
});
