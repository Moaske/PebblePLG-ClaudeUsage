// Claude Usage — your Claude plan usage for watchfaces: the 5-hour session limit and the weekly
// limit, each as a percentage with its reset time, as shown on claude.ai under Settings > Usage.
//
// claude.ai has no public API for this, so the plugin reads the same private endpoint the
// Settings > Usage page uses, signed in with the sessionKey cookie the user pastes in settings.
// It only ever sends GET requests, and only to claude.ai. The endpoint can change without notice.
//
// One source:
//   claude/usage  session, session_resets, session_severity,
//                 weekly,  weekly_resets,  weekly_severity,
//                 key_expires (when the pasted sessionKey runs out, if known)
//
// Thanks to Core Devices / Pebble for the inspiration.

var STORE_KEY = 'claude-usage.connection.v1';
var CLAUDE = 'https://claude.ai';
var USAGE_TTL_MS = 5 * 60 * 1000;
var UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Which limits from claude.ai's list are served, and under which property name.
var LIMITS = { session: 'session', weekly_all: 'weekly' };

// ---------------------------------------------------------------- errors

function fail(code, message) {
  var error = new Error(message);
  error.code = code;
  return error;
}

var NO_KEY = 'No sessionKey yet. Open Claude Usage settings and paste one.';
var KEY_EXPIRED = 'Your sessionKey has expired or was signed out. Open Claude Usage settings and paste a new one.';

// What a claude.ai answer means for the user, by HTTP status.
var HTTP_ERRORS = {
  401: ['AUTH_REQUIRED', KEY_EXPIRED],
  403: ['PERMISSION_DENIED', 'claude.ai refused the request. Check that you are signed in there and still in this organization.'],
  404: ['NOT_FOUND', 'claude.ai has no usage for this organization. Choose another organization in settings.'],
  429: ['RATE_LIMITED', 'claude.ai is busy. Usage will be tried again in a few minutes.']
};

// ---------------------------------------------------------------- the pasted key

/**
 * Finds the sessionKey (and its expiry date, when present) in whatever was pasted: the bare value,
 * "sessionKey=…", or a whole cookie row copied from the browser's developer tools.
 */
function readPaste(text) {
  text = String(text || '');
  var key = text.match(/sk-ant-[A-Za-z0-9_-]{20,}/);
  if (!key) {
    // Not a key in the usual sk-ant- form: accept a single cookie value without spaces.
    var bare = text.trim().replace(/^sessionKey\s*=\s*/i, '').replace(/^["']+|["';]+$/g, '');
    key = /^[A-Za-z0-9_\-.~%+/=]{20,4096}$/.test(bare) ? [bare] : null;
  }
  var expiry = text.match(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/);
  return {
    key: key ? key[0] : null,
    expiresMs: expiry ? Date.parse(expiry[0]) : null
  };
}

// ---------------------------------------------------------------- stored account

async function readAccount() {
  var raw = await Pebble.secureStorage.getItem(STORE_KEY);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (e) { return null; }
}

function writeAccount(account) {
  return Pebble.secureStorage.setItem(STORE_KEY, JSON.stringify(account));
}

async function needAccount() {
  var account = await readAccount();
  if (!account || !account.cookie) throw fail('AUTH_REQUIRED', NO_KEY);
  if (!UUID_RE.test(account.org)) throw fail('INVALID_ARGS', 'Choose your organization in Claude Usage settings.');
  return account;
}

/** What the settings page gets to see: never the key itself. */
function describe(account) {
  if (!account || !account.cookie) return { connected: false };
  return {
    connected: true,
    organizations: account.organizations || [],
    organization: account.org || null,
    expiresMs: account.expiresMs || null
  };
}

// ---------------------------------------------------------------- claude.ai

async function claudeGet(cookie, org, path) {
  var headers = { Accept: 'application/json', Cookie: 'sessionKey=' + cookie };
  if (org) headers.Cookie += '; lastActiveOrg=' + org;
  var response;
  try {
    response = await fetch(CLAUDE + path, { method: 'GET', headers: headers });
  } catch (e) {
    throw fail('PLUGIN_UNAVAILABLE', 'Could not reach claude.ai. Check your internet connection, and that ' +
      '"Connect to claude.ai" is allowed under Claude Usage\'s permissions in the Pebble app.');
  }
  if (response.status < 200 || response.status >= 300) {
    // The path holds the organization id, so only the status is logged.
    console.log('claude.ai answered HTTP ' + response.status);
    var known = HTTP_ERRORS[response.status];
    throw known ? fail(known[0], known[1]) : fail('PLUGIN_UNAVAILABLE', 'claude.ai answered with an error (HTTP ' + response.status + ').');
  }
  try {
    return await response.json();
  } catch (e) {
    throw fail('PLUGIN_UNAVAILABLE', 'claude.ai sent something unexpected. Its usage page may have changed.');
  }
}

async function organizations(cookie) {
  var list = await claudeGet(cookie, null, '/api/organizations');
  var found = (Array.isArray(list) ? list : []).filter(function (o) {
    return o && UUID_RE.test(o.uuid);
  }).map(function (o) {
    return { id: o.uuid, name: typeof o.name === 'string' && o.name ? o.name : 'Organization' };
  });
  if (!found.length) throw fail('PLUGIN_UNAVAILABLE', 'No organizations found for this sessionKey.');
  return found;
}

// ---------------------------------------------------------------- usage

/**
 * claude.ai's usage answer has a list of limits ({kind, percent, severity, resets_at}); older
 * answers only have five_hour / seven_day blocks ({utilization, resets_at}). Seen November 2026.
 */
function limitsFrom(answer) {
  if (Array.isArray(answer.limits) && answer.limits.length) return answer.limits;
  var list = [];
  if (answer.five_hour) list.push({ kind: 'session', percent: answer.five_hour.utilization, resets_at: answer.five_hour.resets_at });
  if (answer.seven_day) list.push({ kind: 'weekly_all', percent: answer.seven_day.utilization, resets_at: answer.seven_day.resets_at });
  return list;
}

function toSec(iso) {
  var ms = typeof iso === 'string' ? Date.parse(iso) : NaN;
  return isNaN(ms) ? null : Math.round(ms / 1000);
}

async function usageProperties(account) {
  var answer = await claudeGet(account.cookie, account.org, '/api/organizations/' + account.org + '/usage?via=plan');
  if (!answer || typeof answer !== 'object') throw fail('PLUGIN_UNAVAILABLE', 'claude.ai sent no usage.');
  var p = {};
  limitsFrom(answer).forEach(function (limit) {
    var name = limit && LIMITS[limit.kind];
    if (!name || p[name] || typeof limit.percent !== 'number' || isNaN(limit.percent)) return;
    var percent = Math.min(100, Math.max(0, limit.percent));
    p[name] = {
      numericValue: { value: percent, unit: '%', min: 0, max: 100 },
      shortText: { text: Math.round(percent) + '%' }
    };
    var resets = toSec(limit.resets_at);
    if (resets !== null) p[name + '_resets'] = { timestamp: { value: resets } };
    if (typeof limit.severity === 'string' && limit.severity) p[name + '_severity'] = { shortText: { text: limit.severity } };
  });
  if (account.expiresMs) p.key_expires = { timestamp: { value: Math.round(account.expiresMs / 1000) } };
  return p;
}

// ---------------------------------------------------------------- settings page

async function handleSettings(message) {
  var type = message && message.type;
  var account = await readAccount();

  if (type === 'status') return describe(account);

  if (type === 'save_key') {
    var pasted = readPaste(message.text);
    if (!pasted.key) throw fail('INVALID_ARGS', 'No sessionKey found in what you pasted. Copy the Value of the sessionKey cookie (it starts with sk-ant-).');
    var orgs = await organizations(pasted.key);
    // A new key for the same account keeps the chosen organization.
    var org = account && orgs.some(function (o) { return o.id === account.org; }) ? account.org : null;
    if (!org && orgs.length === 1) org = orgs[0].id;
    var expires = pasted.expiresMs || (typeof message.expiresMs === 'number' ? message.expiresMs : null);
    account = { cookie: pasted.key, organizations: orgs, org: org, expiresMs: expires };
    await writeAccount(account);
    return describe(account);
  }

  if (type === 'set_org') {
    if (!account || !account.cookie) throw fail('AUTH_REQUIRED', NO_KEY);
    account.organizations = await organizations(account.cookie);
    if (!account.organizations.some(function (o) { return o.id === message.id; })) {
      throw fail('INVALID_ARGS', 'That organization is not in this account.');
    }
    account.org = message.id;
    await writeAccount(account);
    return describe(account);
  }

  if (type === 'set_expiry') {
    if (!account || !account.cookie) throw fail('AUTH_REQUIRED', NO_KEY);
    account.expiresMs = typeof message.expiresMs === 'number' && !isNaN(message.expiresMs) ? message.expiresMs : null;
    await writeAccount(account);
    return describe(account);
  }

  if (type === 'usage') {
    var p = await usageProperties(await needAccount());
    var out = {};
    ['session', 'weekly'].forEach(function (name) {
      if (p[name]) out[name] = { percent: p[name].numericValue.value, resets: p[name + '_resets'] ? p[name + '_resets'].timestamp.value : null };
    });
    return { usage: out };
  }

  if (type === 'forget') {
    await Pebble.secureStorage.removeItem(STORE_KEY);
    return describe(null);
  }

  throw fail('INVALID_ARGS', 'Unknown settings request.');
}

Pebble.registerConfigHandler(function (message, reply) {
  handleSettings(message).then(reply, function (e) {
    console.log('Settings: ' + (e.code || 'error') + ': ' + e.message);
    reply({ error: e.message || 'Something went wrong.' });
  });
});

// ---------------------------------------------------------------- source

Pebble.registerSourceHandler(async function (request, respond) {
  var key = request.category + '/' + request.item;
  if (key !== 'claude/usage') {
    respond.error('INVALID_ARGS', 'Claude Usage has no source ' + key);
    return;
  }
  try {
    var properties = await usageProperties(await needAccount());
    respond.data({ validUntilMs: Date.now() + USAGE_TTL_MS, instances: [{ instanceId: 'claude', properties: properties }] });
  } catch (e) {
    console.log('Usage: ' + (e.code || 'error') + ': ' + e.message);
    respond.error(e.code || 'PLUGIN_UNAVAILABLE', e.message || 'Could not read usage.');
  }
});
