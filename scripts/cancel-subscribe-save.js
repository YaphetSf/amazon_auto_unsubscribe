import { chromium } from "playwright";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";

// Load config from config.json, with env var overrides
const CONFIG_PATH = path.resolve("config.json");
const config = JSON.parse(await fs.readFile(CONFIG_PATH, "utf-8").catch(() => "{}"));

const STORAGE_FILE = path.resolve("storage/amazon-session.json");
const BASE_URL = (process.env.AMAZON_BASE_URL || config.baseUrl || "https://www.amazon.co.uk").replace(/\/$/, "");
const TARGET_URL =
  process.env.AMAZON_SUBSCRIBE_SAVE_URL ||
  config.subscribeAndSaveUrl ||
  `${BASE_URL}/gp/subscribe-and-save/manager`;
const IS_DRY_RUN = process.argv.includes("--dry-run");
const IS_INSPECT = process.argv.includes("--inspect");
const MAX_CANCELLATIONS = Number.parseInt(
  process.env.AMAZON_MAX_CANCELLATIONS || String(config.maxCancellations || 50), 10
);
const EXCLUDE_KEYWORDS = (process.env.AMAZON_EXCLUDE_KEYWORDS || (config.excludeKeywords || []).join(","))
  .split(",")
  .map((k) => k.trim().toLowerCase())
  .filter(Boolean);

const SUBSCRIPTIONS_TAB = /^\s*subscriptions\s*$/i;
const CANCEL_SUBSCRIPTION = /^\s*cancel subscription\s*$/i;
const CONFIRM_CANCELLATION = /^\s*(cancel my subscription|confirm cancellation)\s*$/i;

// The item-level Edit buttons of the Subscriptions tab, in page order. Reading an
// item and clicking its Edit button both go through this one list, so the item
// checked against the exclude keywords is always the item that gets cancelled.
function editButtons(page) {
  return page
    .locator('span.a-button-small.sns-full-width:has(span.a-button-text:text-is("Edit"))')
    .filter({ visible: true });
}

// Runs in the page: from an Edit button, walks up to the smallest container that
// holds exactly one Edit button and returns its text on one line.
function cardText(button) {
  const isEdit = (el) =>
    el.querySelector("span.a-button-text")?.textContent.trim() === "Edit" && el.offsetParent !== null;
  for (let node = button.parentElement; node; node = node.parentElement) {
    const edits = [...node.querySelectorAll("span.a-button-small.sns-full-width")].filter(isEdit);
    if (edits.length > 1) return "";
    if (edits.length === 1 && node.offsetHeight > 100) {
      return node.innerText.replace(/\s+/g, " ").trim();
    }
  }
  return "";
}

async function readItems(page) {
  const buttons = editButtons(page);
  const count = await buttons.count();
  const items = [];
  for (let index = 0; index < count; index += 1) {
    items.push(await buttons.nth(index).evaluate(cardText));
  }
  return items;
}

async function openSubscriptions(page) {
  await page.goto(TARGET_URL, { waitUntil: "domcontentloaded" });
  if (page.url().includes("/ap/signin")) {
    throw new Error('Amazon session expired. Run "npm run login" again.');
  }

  // Switching tabs is not destructive, so it happens in dry-run too. If there is
  // no tab, the list may already be showing.
  await page
    .getByText(SUBSCRIPTIONS_TAB)
    .filter({ visible: true })
    .first()
    .click({ timeout: 5_000 })
    .catch(() => {});

  await editButtons(page).first().waitFor({ timeout: 10_000 }).catch(() => {});
  await page.waitForTimeout(2_000);
}

async function logClickableText(page) {
  const texts = await page.evaluate(() =>
    [...document.querySelectorAll('a, button, span.a-button, input[type="submit"], [role="button"]')]
      .filter((el) => el.offsetParent !== null)
      .map((el) => (el.innerText || el.value || "").trim())
      .filter((text) => text.length > 0 && text.length < 100)
  );
  console.log("  Visible clickable text on this page:");
  for (const text of new Set(texts)) {
    console.log(`    "${text}"`);
  }
}

// When no Edit button is found: show where the "Subscriptions" and "Edit" labels
// are on the page, so a changed tab or button selector can be spotted.
async function logEmptyPage(page) {
  const found = await page.evaluate(() => {
    const describe = (el) => {
      const chain = [];
      for (let node = el; node && node !== document.body && chain.length < 4; node = node.parentElement) {
        const classes = typeof node.className === "string" ? node.className.trim().split(/\s+/).filter(Boolean) : [];
        chain.push(node.tagName.toLowerCase() + classes.slice(0, 4).map((c) => `.${c}`).join(""));
      }
      return `${chain.join(" < ")}${el.offsetParent === null ? " (hidden)" : ""}`;
    };
    const labelled = (pattern) => {
      const hits = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (walker.nextNode() && hits.length < 15) {
        const text = walker.currentNode.nodeValue.trim();
        if (text.length < 40 && pattern.test(text)) hits.push(`"${text}"  ${describe(walker.currentNode.parentElement)}`);
      }
      return hits;
    };
    return {
      title: document.title,
      tabs: labelled(/^subscriptions?\b/i),
      edits: labelled(/^edit$/i)
    };
  });

  console.log(`No subscriptions found.\n  URL: ${page.url()}\n  Title: ${found.title}`);
  for (const [name, hits] of [["Subscriptions", found.tabs], ["Edit", found.edits]]) {
    console.log(`  "${name}" labels: ${hits.length ? "" : "none"}`);
    for (const hit of hits) console.log(`    ${hit}`);
  }
}

// A button or link whose whole label matches. Partial matches are never used:
// "Don't cancel" must not count as "Cancel".
async function findAction(page, label, name) {
  const target = page
    .getByRole("button", { name: label })
    .or(page.getByRole("link", { name: label }))
    .or(page.locator("span.a-button").filter({ hasText: label }))
    .filter({ visible: true })
    .first();
  try {
    await target.waitFor({ timeout: 5_000 });
    return target;
  } catch {
    console.log(`  Could not find "${name}"`);
    await logClickableText(page);
    return null;
  }
}

async function cancelItem(page, index) {
  // Opening the item and its cancellation page is not destructive, so dry-run does it too.
  await editButtons(page).nth(index).click();

  const cancel = await findAction(page, CANCEL_SUBSCRIPTION, "Cancel subscription");
  if (!cancel) return false;
  await cancel.click();

  const confirm = await findAction(page, CONFIRM_CANCELLATION, "Cancel my subscription");
  if (!confirm) return false;

  if (IS_DRY_RUN) {
    await confirm.evaluate((el) => {
      const shown = el.closest(".a-button") || el;
      shown.style.outline = "3px solid red";
      shown.style.backgroundColor = "rgba(255, 0, 0, 0.15)";
    });
    console.log("  Would cancel");
    await page.waitForTimeout(1_000);
    return true;
  }

  await confirm.click();
  await page.waitForTimeout(2_500);
  return true;
}

async function waitForEnter(message) {
  console.log(message);
  await new Promise((resolve) => {
    process.stdin.resume();
    process.stdin.once("data", () => resolve());
  });
}

async function main() {
  try {
    await fs.access(STORAGE_FILE);
  } catch {
    throw new Error(`Missing ${STORAGE_FILE}. Run "npm run login" first to save your Amazon session.`);
  }

  console.log(`Opening ${TARGET_URL}`);
  const browser = await chromium.launch({ headless: false, slowMo: IS_DRY_RUN ? 250 : 150 });
  const context = await browser.newContext({ storageState: STORAGE_FILE });
  const page = await context.newPage();

  await openSubscriptions(page);

  if (IS_INSPECT) {
    await waitForEnter("Inspect mode: review the page in the browser, then press Enter to close it.");
    await browser.close();
    return;
  }

  if (EXCLUDE_KEYWORDS.length > 0) {
    console.log(`Exclude keywords: ${EXCLUDE_KEYWORDS.join(", ")}`);
  }

  // Items before the cursor are the excluded ones (and, in dry-run, the ones
  // already previewed). A real cancellation removes the item at the cursor, so
  // the cursor stays put and the next item moves up into its place.
  let items = await readItems(page);
  let cursor = 0;
  let done = 0;
  let skipped = 0;
  if (items.length === 0) {
    await logEmptyPage(page);
  }

  while (cursor < items.length && done < MAX_CANCELLATIONS) {
    const text = items[cursor];
    console.log(`\n${text || "(could not read this item)"}`);
    if (!text) {
      console.log("  Stopped: cannot check this item against the exclude keywords.");
      break;
    }

    const keyword = EXCLUDE_KEYWORDS.find((k) => text.toLowerCase().includes(k));
    if (keyword) {
      console.log(`  Skipped: matches "${keyword}"`);
      skipped += 1;
      cursor += 1;
      continue;
    }

    if (!(await cancelItem(page, cursor))) break;

    await openSubscriptions(page);
    items = await readItems(page);
    if (IS_DRY_RUN) {
      cursor += 1;
    } else if (items.includes(text)) {
      console.log("  Stopped: the item is still listed after cancelling.");
      break;
    } else {
      console.log("  Cancelled");
    }
    done += 1;
  }

  console.log(`\nFinished. ${IS_DRY_RUN ? "Would cancel" : "Cancelled"} ${done}, skipped ${skipped}.`);

  // Save the session so cookies stay fresh for the next run
  await context.storageState({ path: STORAGE_FILE });
  await browser.close();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
