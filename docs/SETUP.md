# Setup guide

Everything is configured in the app under **Settings**. Keys are saved in your browser only, and each one is sent only to its own service.

You need **one** AI option to analyse photos. Gemini is the quickest and the only one that searches the web by itself. Notion is optional and needs only a token.

- [Google Gemini](#google-gemini)
- [Groq](#groq)
- [OpenRouter](#openrouter)
- [Mistral](#mistral)
- [Ollama](#ollama)
- [LM Studio](#lm-studio)
- [On this device](#on-this-device)
- [Jina Search](#jina-search)
- [Notion](#notion)
- [Optional proxy](#optional-proxy)
- [The test buttons](#the-test-buttons)

## Google Gemini

1. Open <https://aistudio.google.com/apikey> and sign in with a Google account.
2. Create an API key and copy it.
3. In the app: **Settings > AI model**, choose **Google Gemini**, paste the key.
4. Tap **Load list**. This checks the key and shows the models it can use. Pick one.
5. Tap **Test the model with a photo**, then **Test the web search**.

The free tier is limited per minute and per day; a "rate limit" error means wait or switch model.

**Web search** is what gives records their documentation links and prices. Three choices:

- **Google Search (through Gemini).** Gemini searches Google itself. Google's [pricing page](https://ai.google.dev/gemini-api/docs/pricing) lists this as not available on the free tier for Gemini 3 models, and free of charge with a daily limit for the Gemini 2.5 Flash models. On a free key a Gemini 3 model gives no error: it answers from memory. The app detects that and asks a Gemini 2.5 Flash model to run the search, while your chosen model still writes the record. On a key with billing enabled, your chosen model searches.
- **Jina Search.** The app runs the search itself and hands the results to Gemini. Needs a [Jina key](#jina-search).
- **None.** Records get a description and tags only.

**Test the web search** tells you which case you are in. A card whose search did not run says so, with the reason.

## Groq

1. Open <https://console.groq.com/keys>, sign in, create a key.
2. In the app: **Settings > AI model > Other provider or local server**, service **Groq**, paste the key.
3. Tap **Load list** and pick a model that accepts images (check Groq's documentation for its vision models).
4. Tap **Test the model with a photo**.

## OpenRouter

1. Open <https://openrouter.ai/keys>, sign in, create a key.
2. In the app: service **OpenRouter**, paste the key.
3. Tap **Load list** and choose a model that accepts images. Models whose name ends in `:free` cost nothing, with a small daily quota.
4. Tap **Test the model with a photo**.

## Mistral

1. Open <https://console.mistral.ai/api-keys>, sign in, create a key.
2. In the app: service **Mistral**, paste the key, tap **Load list**, pick a model that accepts images.
3. Tap **Test the model with a photo**.

## Ollama

Works only in a browser on the computer that runs Ollama. A phone cannot reach it from the published site.

1. Install Ollama from <https://ollama.com> and pull a vision model.
2. Set the environment variable `OLLAMA_ORIGINS` to the app's origin, which Settings shows (for example `https://b2renger.github.io`), then restart Ollama. Per-system steps: <https://docs.ollama.com/faq>.
3. In the app: service **Ollama**, tap **Load list**, pick your model.
4. Tap **Test the model with a photo**.

Your browser may ask for permission to reach your local network. Allow it.

## LM Studio

Works only in a browser on the computer that runs LM Studio.

1. In LM Studio, load a vision model and start the local server.
2. In the server settings, turn on **Enable CORS**: <https://lmstudio.ai/docs/developer/core/server/settings>.
3. In the app: service **LM Studio**, tap **Load list**, pick your model.
4. Tap **Test the model with a photo**.

## On this device

**Experimental.** A small vision model that runs inside the browser, so photos never leave the device and no key is needed. It has not been confirmed on phones yet: the test button is how you find out whether yours can run it.

1. In the app: **Settings > AI model**, choose **On this device, in the browser (experimental)**.
2. Pick a model. Start with **VisionPsy2 490M** (about 360 MB); the 850M one (about 580 MB) needs more memory.
3. On Wi-Fi, tap **Download and load the model**. The files come from Hugging Face and stay in the browser's storage.
4. Tap **Test the model with a photo**. The first run can take a few minutes.

If it crashes: a phone's graphics chip does not always survive a model. With **Run on** set to Automatic, the app reloads the model another way (graphics chip, then graphics chip for text only, then processor only), tries again, and remembers what worked on this device. If every way crashes, the message lists what was tried and what the engine reported; that text is what to send when asking for help.

What to expect:

- It is slower and less accurate than Gemini. Reading a label is its strong point; counting and following a strict format are weaker.
- With WebGPU (Chrome on a recent Android phone or a computer) it runs on the graphics chip. Without it, it runs on the processor, much more slowly.
- It cannot search the web. Documentation and prices need [Jina Search](#jina-search), and a model this small writes weaker records from search results than Gemini does.
- Up to two photos per item are read.

How it works: the models are [VisionPsy2](https://huggingface.co/collections/qvac/visionpsy2) GGUF files, run by [wllama](https://github.com/ngxson/wllama), which is llama.cpp compiled to WebAssembly.

## Jina Search

Used with **Other provider or local server**, whose models cannot search the web, and optionally with Gemini. The app runs the search itself and gives the titles, links and snippets to your model.

1. Open <https://jina.ai/api-dashboard> and get an API key. A new key comes with free tokens; every search takes a fixed amount from that balance.
2. In the app: under **Web search for documentation and prices**, keep **Jina Search** and paste the key.
3. Tap **Test the web search**.

The brand and model of each object are sent to jina.ai. Choose **None** to avoid that; records then get a description and tags only.

## Notion

The app calls Notion's API straight from your browser. All it needs is a token and access to one table.

**1. Create the table.** In Notion, create a new page and, under **Get started with**, select **Table** (it may sit behind **•••**). Name it, for example "Inventory". Leave it empty: the app adds its columns on the first sync.

**2. Create a connection and its token.** You must be a Workspace Owner.

1. Open the Developer portal: <https://app.notion.com/developers/connections>.
2. In the **Developer connections** tab, select **New connection** and give it a name, for example "AInventory".
3. Choose **API token** as the authentication method, then **Create connection**.
4. In the connection's **Configuration** tab, make sure it may read, update and insert content, then copy the **API token**.

Notion's own instructions: <https://developers.notion.com/guides/connections-and-tokens/internal-connections>.

**3. Let the connection use the table.** A new connection can see nothing until you share something with it. Either:

- open the table in Notion, select **•••** (top right) > **Connections** > **+ Add connection**, and pick your connection; or
- in the Developer portal, open the connection's **Content access** tab, select **Edit access** and tick the table.

Without this step the token works but sees no table.

**4. Connect the app.** In **Settings > Notion**, paste the token and tap **Test the Notion connection**.

**5. Sync.** **Export > Sync to Notion**, choose the table, press **Sync**.

The columns the app adds: Brand, Model, Category, Quantity, Tags, Description, Documentation, Product page, Unit price, Currency, Price source, Price date, Location, Condition, Serial, Notes, Confidence, Photo, Added. A column that already exists under one of these names with another type is left alone and reported.

## Optional proxy

You normally do not need this. The app calls Notion directly, as AI Bookmark Manager does.

A proxy is a fallback for the case where **Test the Notion connection** reports that Notion cannot be reached from your browser, for example on a network that blocks it. Because your Notion token passes through the proxy, only use one you run yourself. The repository includes a small private one for your own free Cloudflare account. It only accepts requests from your copy of the app and only forwards to Notion.

1. Create a free account at <https://dash.cloudflare.com>.
2. Go to **Workers & Pages**, create a new **Worker**, and deploy the default "Hello World" one.
3. Open its code editor, delete the sample code, and paste the contents of [`proxy/cloudflare-worker.js`](../proxy/cloudflare-worker.js).
4. At the top of the file, check `ALLOWED_ORIGINS`. It must contain the origin of the site you use the app from, which Settings shows, for example `https://b2renger.github.io` (no path, no trailing slash).
5. Deploy. Copy the Worker's address, which looks like `https://something.your-name.workers.dev`.
6. In the app: **Settings > Notion > Optional: use a proxy**, set the proxy URL to that address followed by `/?`.
7. Tap **Test the Notion connection**.

When running the app locally with `npm run dev`, a built-in proxy is available at `/api/proxy/?`.

## The test buttons

Each test makes one real request with the values typed in Settings, before you save them.

| Button | What it does | What a failure usually means |
| --- | --- | --- |
| **Load list** | Asks the service for its models. | Wrong key, wrong endpoint URL, or a local server that does not allow this site. |
| **Test the model with a photo** | Sends a small generated picture of a label and checks the model reads the code on it. | The model does not accept images, or the key cannot use it. |
| **Test the web search** | Google Search: looks up "Arduino Uno R3" and reports whether Google really answered, and through which model. Jina: runs one search. | Google Search is not included with your key for any model the app tried, or the Jina key is missing or empty. |
| **Test the Notion connection** | Checks, in order: Notion can be reached, it accepts the token, the connection sees a table. Reads only. | The message says which of the three failed and what to change. |
