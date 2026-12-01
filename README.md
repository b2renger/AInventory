# AInventory

Photograph your technical gear (Arduino boards, DMX fixtures, projectors, screens, speakers, components, peripherals), let Gemini identify and document it, then sync the inventory to a Notion table.

Built on the same principle as [AI-bookmark-manager](https://github.com/b2renger/AI-bookmark-manager): a static site with no server, your own API keys kept in your browser, and an installable PWA.

## How it works

1. **Photo.** Take a photo on your phone, or choose photos. Each one is resized in the browser into two JPEG copies: one for the AI (1280 px by default) and a small thumbnail (320 px) that is kept and sent to Notion.
2. **Identify.** Gemini looks at the photo and returns a name, brand, model, category, quantity and every piece of text it could read on the object, with a confidence level.
3. **Check.** You confirm or correct the brand and model. When both were read on the object itself, this step is skipped (you can turn that off).
4. **Research.** Gemini searches the web for that exact model and returns a description, tags, a documentation link, a product page, a price with its source, and a product picture when one loads.
5. **Sync.** The records go to a Notion table. They can also be exported as CSV or JSON.

The two AI steps are separate on purpose. A photo is weaker evidence than a model number, so the web search only runs on an identity a person has seen.

### What the app does to keep records honest

- A link is marked "not confirmed" unless the search results or a page fetch reported by the API back it up.
- A price is recorded only with the page it comes from, and with the date it was looked up.
- When no web search backed an answer, the record keeps a description and tags but no links and no price.
- A product picture found online is kept only if the browser can actually load it.
- Quantity is a suggestion. Counting three projectors works; counting a bin of LEDs does not.

## Setup

### Gemini

Open **Settings** and paste a Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey). Press **Load list** to see the models your key can use and pick one.

Web search (Google Search grounding) is billed by Google separately from tokens. Check the [Gemini pricing page](https://ai.google.dev/gemini-api/docs/pricing) for what your plan includes. You can turn it off in Settings; records then get a description and tags only.

### Notion

1. In Notion, create an internal integration and copy its token.
2. Create an empty table and share it with the integration (••• > Connections).
3. Deploy `proxy/cloudflare-worker.js` as a Cloudflare Worker. Notion's API refuses calls made directly from a browser, so this relay is required. Edit `ALLOWED_ORIGINS` to match where you host the app. If you already run the bookmark manager's Worker, it allows `api.notion.com` too and can be reused as is.
4. In **Settings > Notion**, paste the token and the Worker's address ending in `/?`.
5. **Export > Sync to Notion**, choose the table, press **Sync**.

The app adds the columns it needs: Brand, Model, Category, Quantity, Tags, Description, Documentation, Product page, Unit price, Currency, Price source, Price date, Location, Condition, Serial, Notes, Confidence, Photo, Added. A column that already exists under one of these names with another type is left alone and reported.

Photos: Notion stores a file as either a public link or an upload, not as base64 text. The thumbnail is therefore uploaded through Notion's File Upload API and attached to the **Photo** column, next to the product picture link when there is one.

Same brand and model already in the table: by default the quantity is added to that row instead of creating a second one.

## Privacy

- Keys are stored in this browser's `localStorage` and sent only to their own service (Gemini to Google, the Notion token to Notion through your proxy).
- Items and photos are stored in this browser's IndexedDB. Use **Export > JSON backup** to keep a copy or move to another device.
- Photos are sent to Google for analysis. Free Gemini usage falls under Google's unpaid-use terms.

## Run locally

Requires Node.js 22+.

```bash
npm install
npm run dev
```

Then open http://localhost:3000. The dev server includes a local Notion proxy at `/api/proxy/?`, used automatically.

## Deploy

In the repository settings, set **Pages > Source** to **GitHub Actions**, then push to `main`. The workflow in `.github/workflows/deploy.yml` builds and publishes the site. The last number of the version shown in the app is the deployment counter.

## Layout

| Path | Role |
| --- | --- |
| `App.tsx` | State, the two-step pipeline, saving |
| `components/` | Capture bar, item card, settings, Notion sync |
| `lib/image.ts` | Resizing and base64 handling |
| `lib/store.ts` | IndexedDB storage |
| `services/gemini.ts`, `services/prompt.ts`, `services/json.ts` | Identification, research, parsing and URL checks |
| `services/notion.ts` | Table layout, photo upload, sync |
| `proxy/cloudflare-worker.js` | Your private Notion relay |
