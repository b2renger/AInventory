# AInventory

Photograph your technical gear (Arduino boards, DMX fixtures, projectors, screens, speakers, components, peripherals), let an AI model identify and document it, then sync the inventory to a Notion table.

Built on the same principle as [AI-bookmark-manager](https://github.com/b2renger/AI-bookmark-manager): a static site with no server, your own API keys kept in your browser, and an installable PWA.

## How it works

1. **Photo.** Take a photo on your phone, or choose photos. Each one is resized in the browser into two JPEG copies: one for the AI (1280 px by default) and a small thumbnail (320 px) that is kept and sent to Notion.
2. **Identify.** The AI looks at the photo and returns a name, brand, model, category, quantity and every piece of text it could read on the object, with a confidence level.
3. **Check.** You confirm or correct the brand and model. When both were read on the object itself, this step is skipped (you can turn that off).
4. **Research.** The AI looks that exact model up on the web and returns a description, tags, a documentation link, a product page, a price with its source, and a product picture when one loads.
5. **Sync.** The records go to a Notion table. They can also be exported as CSV or JSON.

The two AI steps are separate on purpose. A photo is weaker evidence than a model number, so the web search only runs on an identity a person has seen.

### What the app does to keep records honest

- A link is marked "not confirmed" unless the search results or a page fetch reported by the API back it up.
- A price is recorded only with the page it comes from, and with the date it was looked up.
- When no web search backed an answer, the record keeps a description and tags but no links and no price.
- A product picture found online is kept only if the browser can actually load it.
- Quantity is a suggestion. Counting three projectors works; counting a bin of LEDs does not.

## Setup

The step-by-step version, one section per service, is in [docs/SETUP.md](docs/SETUP.md). Settings links to it from every field and has test buttons for the model, the web search and the Notion connection.

### AI model

**Settings > AI model** offers two choices.

**Google Gemini (recommended).** Paste a Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey), press **Load list** and pick a model. Gemini searches the web itself (Google Search grounding), which Google bills separately from tokens: check the [pricing page](https://ai.google.dev/gemini-api/docs/pricing) for what your plan includes. With search turned off, records get a description and tags only.

**Other provider or local server.** Any OpenAI-compatible endpoint: Groq, OpenRouter, Mistral, Ollama, LM Studio, or a custom URL.

- The model must accept images. The app cannot tell which ones do, so check the service's documentation.
- These models cannot search the web. The app runs the search itself through [Jina Search](https://jina.ai) (your own Jina key) and hands the results to the model. The brand and model of each object are sent to jina.ai. Without it, records get a description and tags only.
- Ollama and LM Studio only work in a browser on the computer that runs them, and must allow this site (`OLLAMA_ORIGINS` for Ollama, **Enable CORS** in LM Studio).

There is no in-browser model. Reading a part number off a label and returning a strict record is beyond the small vision models a phone browser can run today, and they cannot search the web.

### Notion

**1. Create the table.** In Notion, create a new page and, under **Get started with**, select **Table** (it may sit behind **•••**). Name it, for example "Inventory". Leave it empty: the app adds its columns on the first sync.

**2. Create a token.** You must be a Workspace Owner.

1. Open the [Developer portal](https://app.notion.com/developers/connections), tab **Developer connections**, and select **New connection**.
2. Give it a name (for example "AInventory"), choose **API token** as the authentication method, and select **Create connection**.
3. In its **Configuration** tab, make sure the connection may read, update and insert content, then copy the **API token**.

**3. Let the token fill the table.** A new connection can see nothing until you give it access. Either:

- in the Developer portal, open the connection's **Content access** tab, select **Edit access** and tick the table; or
- open the table in Notion, select **•••** (top right) > **Connections** > **+ Add connection**, and pick your connection.

**4. Set up the proxy.** Notion's API refuses calls made directly from a browser, so a relay is required. Deploy `proxy/cloudflare-worker.js` as a Cloudflare Worker and edit `ALLOWED_ORIGINS` to match where you host the app. If you already run the bookmark manager's Worker, it allows `api.notion.com` too and can be reused as is.

**5. Connect the app.** In **Settings > Notion**, paste the token and the Worker's address ending in `/?`. Then **Export > Sync to Notion**, choose the table, press **Sync**.

The app adds the columns it needs: Brand, Model, Category, Quantity, Tags, Description, Documentation, Product page, Unit price, Currency, Price source, Price date, Location, Condition, Serial, Notes, Confidence, Photo, Added. A column that already exists under one of these names with another type is left alone and reported.

Photos: Notion stores a file as either a public link or an upload, not as base64 text. The thumbnail is therefore uploaded through Notion's File Upload API and attached to the **Photo** column, next to the product picture link when there is one.

Same brand and model already in the table: by default the quantity is added to that row instead of creating a second one.

## In the background

Photos are saved before any analysis starts, so nothing is lost if you leave. Analyses keep running for a while after you switch away, but browsers may pause them (Chrome on Android after about five minutes). Unfinished items resume the next time the app opens. An optional setting sends a notification when a batch finishes or pauses. While the app is in front, it keeps the screen awake during a batch.

## Privacy

- Keys are stored in this browser's `localStorage` and sent only to their own service (the AI key to its provider, the Notion token to Notion through your proxy).
- Items and photos are stored in this browser's IndexedDB. Use **Export > JSON backup** to keep a copy or move to another device.
- Photos are sent to the AI provider you chose. Free Gemini usage falls under Google's unpaid-use terms.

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
| `services/ai.ts` | Picks the provider for the two steps |
| `services/gemini.ts`, `services/openaiCompatible.ts`, `services/search.ts` | Gemini, OpenAI-compatible endpoints, Jina web search |
| `services/prompt.ts`, `services/json.ts` | Prompts, parsing and URL checks |
| `lib/background.ts`, `public/sw-background.js` | Keep-alive, notifications, wake lock |
| `services/notion.ts` | Table layout, photo upload, sync |
| `proxy/cloudflare-worker.js` | Your private Notion relay |
