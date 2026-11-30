# Claude Usage

See the usage of your paid Claude plan on your Pebble: the 5-hour **session** limit and the **weekly** limit, each as a percentage with its reset time. These are the same numbers as on claude.ai under Settings → Usage.

> **Based on Core Devices' [Claude plugin](https://github.com/coredevices/pebble-apps/tree/main/claude).** The organization choice and request handling come from their code; messaging is removed and a usage source is added. Not affiliated with Anthropic or Core Devices.

*Uses claude.ai's private, cookie-authenticated web API, not the Anthropic API. It can change or stop working without notice.*

## Setup

The Pebble app only allows its built-in web sign-in for Core Devices' own plugins, so Claude Usage asks you to paste your claude.ai `sessionKey` cookie instead:

1. On a computer, sign in at claude.ai in Chrome, Edge or Firefox.
2. Press **F12** and open **Application** (Firefox: **Storage**) → **Cookies** → `https://claude.ai`.
3. Click `sessionKey` and copy its whole **Value** (it starts with `sk-ant-`).
4. Open Claude Usage settings on your phone, paste it and tap **Connect**.
5. With more than one organization, pick the one that holds your Claude plan. The settings page shows its usage right away; if it finds no limits, switch organization under **Account**.

**What you're handing over:** the `sessionKey` gives full access to your Claude account. Claude Usage stores it in `Pebble.secureStorage` (encrypted by the phone) and only ever sends it to claude.ai, in GET requests for your organizations and your usage. Signing out of claude.ai in that browser, or the cookie expiring, makes it stop working: paste a new one under **Account → Paste a new sessionKey**. **Disconnect** removes the saved key from the phone; it does not sign you out of claude.ai.

## Source

| Source | Property | Type | Example |
|---|---|---|---|
| `claude/usage` | `session` | `numericValue` (0–100, `%`), `shortText` | 2 / "2%" |
| | `session_resets` | `timestamp` | when the 5-hour window resets |
| | `session_severity` | `shortText` | "normal" |
| | `weekly` | `numericValue` (0–100, `%`), `shortText` | 8 / "8%" |
| | `weekly_resets` | `timestamp` | when the weekly limit resets |
| | `weekly_severity` | `shortText` | "normal" |

One instance (`claude`), refreshed every 5 minutes. A limit your plan doesn't have is left out (for example, plans without a 5-hour session limit have no `session` properties).

## Using it from your watchface

```js
Pebble.subscribeToSource({
  plugin: '2482d1ee-9497-4aa2-b403-2064f76f1025',
  category: 'claude',
  item: 'usage',
  properties: ['session', 'session_resets', 'weekly', 'weekly_resets'],
  onData: function (data) {
    var p = data.instances[0].properties;
    // p.session.numericValue.value -> 2, p.weekly.shortText.text -> "8%",
    // p.weekly_resets.timestamp.value -> Unix seconds
  },
  onError: function (err) { console.log(err.code + ': ' + err.message); }
});
```

Errors you can get: `AUTH_REQUIRED` (no sessionKey pasted yet, or it expired), `INVALID_ARGS` (no organization chosen), `RATE_LIMITED`, `PERMISSION_DENIED` and `PLUGIN_UNAVAILABLE`.

## Endpoint

`GET https://claude.ai/api/organizations/{org}/usage?via=plan`, the request claude.ai's Settings → Usage page makes. The plugin reads its `limits` list (`kind`, `percent`, `severity`, `resets_at`) and falls back to the `five_hour` / `seven_day` blocks when that list is missing. Seen November 27, 2026.
