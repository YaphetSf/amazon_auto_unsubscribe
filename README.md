# Amazon Subscribe & Save Auto Cancel

This project uses Playwright to automate the Amazon Subscribe & Save cancellation flow.

## How it works

1. Open a real browser window with your saved Amazon session.
2. Open the Subscribe & Save page and switch to the `Subscriptions` tab.
3. Go down the list. Skip any item whose text contains an exclude keyword.
4. For each other item: `Edit` → `Cancel subscription` → `Cancel my subscription`.
5. Reload and check the item is gone before moving on.

## Setup

```bash
npm install
npx playwright install chromium
```

## Configuration

Copy the example config and edit it:

```bash
cp config.example.json config.json
```

```json
{
  "baseUrl": "https://www.amazon.co.uk",
  "subscribeAndSaveUrl": "https://www.amazon.co.uk/auto-deliveries/subscriptionList?ref_=sns_discover_m_d_nav_mys",
  "excludeKeywords": ["purina", "cat"],
  "maxCancellations": 50
}
```

| Field | Description |
|---|---|
| `baseUrl` | Your Amazon domain (e.g. `amazon.co.uk`, `amazon.com`, `amazon.de`) |
| `subscribeAndSaveUrl` | The full URL of your Subscribe & Save management page |
| `excludeKeywords` | Items whose text contains any keyword (case-insensitive) are skipped |
| `maxCancellations` | Maximum number of subscriptions to cancel per run |

Environment variables (`AMAZON_BASE_URL`, `AMAZON_SUBSCRIBE_SAVE_URL`, `AMAZON_EXCLUDE_KEYWORDS`, `AMAZON_MAX_CANCELLATIONS`) will override config.json values if set.

## Login (first-time or session expired)

Only needed once. Run again if your session expires (scripts fail to load the page or get redirected to the login page).

```bash
npm run login
```

A browser window will open at your configured Amazon domain. Log in manually (including MFA if needed), then go back to the terminal and press Enter. Your session will be saved to `storage/amazon-session.json` and the browser will close. After this, all other commands will reuse the saved session automatically.

## Usage

```bash
npm test              # Dry-run: goes through every item, cancels nothing
npm run cancel_all    # Actually cancel subscriptions
npm run inspect       # Open the page without clicking anything
```

Run `npm test` first and check which items it would cancel and which it skips.

The run stops instead of guessing when:

- an item's text can't be read, so the exclude keywords can't be checked
- a `Cancel subscription` or `Cancel my subscription` button isn't found; it prints the page's clickable labels so the selectors can be updated
- an item is still listed after cancelling
