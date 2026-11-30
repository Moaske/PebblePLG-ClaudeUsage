# Claude Usage

Your Claude plan usage on your Pebble: the 5-hour **session** limit and the **weekly** limit, each as a percentage with its reset time. These are the same numbers claude.ai shows under Settings → Usage. For paid Claude plans.

> **Unofficial.** Not made by or affiliated with Anthropic. claude.ai has no public API for plan usage, so Claude Usage reads the same private page your browser uses. A change at claude.ai can stop it working until the plugin is updated.

Thanks to Pebble and Core Devices for the inspiration: their [Claude plugin](https://github.com/coredevices/pebble-apps/tree/main/claude) showed the way.

## Setup

The Pebble app only lets its makers' own plugins use web sign-in, so you copy your claude.ai sign-in cookie, the `sessionKey`, once from your browser:

1. On a computer, sign in at claude.ai in Chrome, Edge or Firefox.
2. Press **F12**. Open **Application** (Firefox: **Storage**), then **Cookies** → `https://claude.ai`.
3. Click the row named exactly `sessionKey`. Copy its whole value from the panel that opens (it starts with `sk-ant-`), and note its **Expires** date.
4. Open Claude Usage settings on your phone, paste the key, fill in the expiry date and tap **Connect**. If you copy the whole row instead of just the value, the date is filled in for you.
5. With more than one organization, pick the one that holds your Claude plan. The settings page shows its usage right away.

### Your sessionKey is a key to your whole Claude account

Anyone who has it can use your Claude account. Claude Usage keeps it in `Pebble.secureStorage` (encrypted by the phone), never shows it again, and only sends it to claude.ai, in GET requests for your organizations and your usage. Never paste it anywhere else. **Remove the key from this phone** in settings deletes it from the phone; to make the key itself useless, sign out of claude.ai in that browser.

### The key expires

A sessionKey lasts about four weeks. It also stops working when you sign out of claude.ai in that browser. Then your watch stops getting usage, and you repeat the steps above and paste a new key (settings → **Paste a new sessionKey**). The settings page shows the expiry date and warns you three days ahead; watchfaces can read it too (`key_expires`).

## Source

| Source | Property | Type | Example |
|---|---|---|---|
| `claude/usage` | `session` | `numericValue` (0–100, `%`), `shortText` | 2 / "2%" |
| | `session_resets` | `timestamp` | when the 5-hour window resets |
| | `session_severity` | `shortText` | "normal" |
| | `weekly` | `numericValue` (0–100, `%`), `shortText` | 8 / "8%" |
| | `weekly_resets` | `timestamp` | when the weekly limit resets |
| | `weekly_severity` | `shortText` | "normal" |
| | `key_expires` | `timestamp` | when the pasted sessionKey runs out (only if known) |

One instance (`claude`), refreshed every 5 minutes. A limit your plan doesn't have is left out (for example, plans without a 5-hour session limit have no `session` properties).

## Using it from your watchface

```js
Pebble.subscribeToSource({
  plugin: '2482d1ee-9497-4aa2-b403-2064f76f1025',
  category: 'claude',
  item: 'usage',
  properties: ['session', 'session_resets', 'weekly', 'weekly_resets', 'key_expires'],
  onData: function (data) {
    var p = data.instances[0].properties;
    // p.session.numericValue.value -> 2, p.weekly.shortText.text -> "8%",
    // p.weekly_resets.timestamp.value -> Unix seconds
  },
  onError: function (err) { console.log(err.code + ': ' + err.message); }
});
```

Errors you can get:

| Code | Meaning |
|---|---|
| `AUTH_REQUIRED` | No key pasted yet, or it expired or was signed out: paste a new one |
| `INVALID_ARGS` | No organization chosen yet |
| `NOT_FOUND` | This organization has no plan usage: choose the other one |
| `PERMISSION_DENIED` | claude.ai refused the request |
| `RATE_LIMITED` | claude.ai is busy; tried again later |
| `PLUGIN_UNAVAILABLE` | No connection, or claude.ai's page changed |

## How it works

`GET https://claude.ai/api/organizations/{org}/usage?via=plan`, the request claude.ai's Settings → Usage page makes, with the `sessionKey` cookie. The plugin reads its `limits` list (`kind`, `percent`, `severity`, `resets_at`) and falls back to the `five_hour` / `seven_day` blocks when that list is missing. Seen November 2026.

## Building

`build-pbw.py` makes `build/claude-usage.pbw` from this repo without the Pebble SDK; the GitHub Actions workflow runs it on every push and offers the pbw as an artifact.
