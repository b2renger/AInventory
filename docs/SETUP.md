# Setup guide

Everything is configured in the app under **Settings**. Keys are saved in your browser only, and each one is sent only to its own service.

You need **one** AI option to analyse photos. Gemini is the quickest and the only one that searches the web by itself. Notion is optional and needs a proxy.

- [Google Gemini](#google-gemini)
- [Groq](#groq)
- [OpenRouter](#openrouter)
- [Mistral](#mistral)
- [Ollama](#ollama)
- [LM Studio](#lm-studio)
- [Jina Search](#jina-search)
- [Notion](#notion)
- [Your own proxy](#your-own-proxy)
- [The test buttons](#the-test-buttons)

## Google Gemini

1. Open <https://aistudio.google.com/apikey> and sign in with a Google account.
2. Create an API key and copy it.
3. In the app: **Settings > AI model**, choose **Google Gemini**, paste the key.
4. Tap **Load list**. This checks the key and shows the models it can use. Pick one.
5. Tap **Test the model with a photo**, then **Test the web search**.

The free tier is limited per minute and per day; a "rate limit" error means wait or switch model.

**Search the web** (Google Search grounding) is what gives records their documentation links and prices. Google counts and bills searches separately from the model, and not every key or model includes it: <https://ai.google.dev/gemini-api/docs/pricing>. The web search test tells you whether yours does. If it does not, turn the option off; records then get a description and tags only.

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

## Jina Search

Only used with **Other provider or local server**. Those models cannot search the web, so the app runs the search itself and gives the titles, links and snippets to your model.

1. Open <https://jina.ai/api-dashboard> and get an API key. A new key comes with free tokens; every search takes a fixed amount from that balance.
2. In the app: under **Web search for documentation and prices**, keep **Jina Search** and paste the key.
3. Tap **Test the web search**.

The brand and model of each object are sent to jina.ai. Choose **None** to avoid that; records then get a description and tags only.

## Notion

Notion sync needs [your own proxy](#your-own-proxy): Notion's API refuses calls made directly from a web page.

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

**4. Connect the app.** In **Settings > Notion**, paste the token. In **Proxy for Notion**, set your proxy URL. Tap **Test the Notion connection**.

**5. Sync.** **Export > Sync to Notion**, choose the table, press **Sync**.

The columns the app adds: Brand, Model, Category, Quantity, Tags, Description, Documentation, Product page, Unit price, Currency, Price source, Price date, Location, Condition, Serial, Notes, Confidence, Photo, Added. A column that already exists under one of these names with another type is left alone and reported.

## Your own proxy

Needed only for **Notion sync**. Analysing photos works without it.

Public CORS proxies are not a good fit here: your Notion token would pass through a third party. The repository includes a small private proxy you run on your own free Cloudflare account. It only accepts requests from your copy of the app and only forwards to Notion.

If you already run the proxy from AI Bookmark Manager, it allows Notion too: reuse its URL, provided its `ALLOWED_ORIGINS` contains the origin you use AInventory from.

1. Create a free account at <https://dash.cloudflare.com>.
2. Go to **Workers & Pages**, create a new **Worker**, and deploy the default "Hello World" one.
3. Open its code editor, delete the sample code, and paste the contents of [`proxy/cloudflare-worker.js`](../proxy/cloudflare-worker.js).
4. At the top of the file, check `ALLOWED_ORIGINS`. It must contain the origin of the site you use the app from, which Settings shows, for example `https://b2renger.github.io` (no path, no trailing slash).
5. Deploy. Copy the Worker's address, which looks like `https://something.your-name.workers.dev`.
6. In the app: **Settings > Proxy for Notion**, set the proxy URL to that address followed by `/?`, for example `https://something.your-name.workers.dev/?`.
7. Tap **Test the Notion connection**.

Cloudflare's own documentation for this kind of Worker: <https://developers.cloudflare.com/workers/examples/cors-header-proxy/>.

When running the app locally with `npm run dev`, a built-in proxy is available at `/api/proxy/?` and is selected automatically.

## The test buttons

Each test makes one real request with the values typed in Settings, before you save them.

| Button | What it does | What a failure usually means |
| --- | --- | --- |
| **Load list** | Asks the service for its models. | Wrong key, wrong endpoint URL, or a local server that does not allow this site. |
| **Test the model with a photo** | Sends a small generated picture of a label and checks the model reads the code on it. | The model does not accept images, or the key cannot use it. |
| **Test the web search** | Gemini: looks up "Arduino Uno R3" and checks Google Search really answered. Other providers: runs one Jina search. | Search is not included with your key or model, or the Jina key is missing or empty. |
| **Test the Notion connection** | Checks, in order: the proxy answers, Notion accepts the token, the connection sees a table. Reads only. | The message says which of the three failed and what to change. |
