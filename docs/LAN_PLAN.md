# AInventory on a local network: plan

**Status: plan only. Nothing described here is built.** Written 2026-12-03. It records the direction chosen in discussion and the checks behind it, so the work can start later without redoing them.

## The idea

A desktop app runs on one computer of the local network. It does the compute and holds the data:

- a vision model, to identify what is in a photo;
- web search and page reading, to find documentation and prices;
- the database, replacing Notion.

The phone stays what it is today: the device that captures, edits and authors. It opens a web page served by the desktop app. No account, no cloud key, no Docker.

Why a dedicated app and not LlmOnLan: LlmOnLan only does inference, and by its own rule its farm keeps no data. An inventory server has to keep data, search the web and serve a database. One app that does all three is simpler to hand to someone else than a farm plus extra services. LlmOnLan stays usable as an optional model provider (see [The model](#the-model)).

## What exists and carries over

The published app (the PWA in this repository) stays as the no-install, cloud-key mode. Most of its code is plain TypeScript with no browser dependency, and moves to the server unchanged:

| Today, in the browser | On the LAN |
| --- | --- |
| `services/prompt.ts`, `services/json.ts` (prompts, parsing, link checks) | Same files, run by the server |
| `services/gemini.ts`, `services/openaiCompatible.ts`, `services/search.ts` | Same files, run by the server; an OpenAI-compatible endpoint becomes the main route |
| `lib/image.ts` (resize in the browser) | Stays on the phone: photos are resized before upload |
| `lib/store.ts` (IndexedDB) | Becomes the phone's outbox for photos not uploaded yet |
| `services/notion.ts`, `services/export.ts` | Become export targets of the server |
| `components/` (capture, item card, review) | Same UI, talking to the server's API instead of local storage |

So the phone UI needs one new seam: a "backend" that is either *this browser* (today) or *a server* (LAN).

## Architecture

```
  phone (browser)                          desktop app (one computer on the LAN)
  ┌───────────────────────────┐            ┌──────────────────────────────────────────────┐
  │ capture · review · edit   │   HTTP     │ web server: the phone UI + the API           │
  │ outbox when Wi-Fi drops   │◄──────────►│ job queue: identify → (check) → research     │
  └───────────────────────────┘    LAN     │ model: bundled llama.cpp, or an endpoint     │
                                           │ search: pluggable, pages read server-side    │
  desktop window                           │ database: one SQLite file + a photos folder  │
  ┌───────────────────────────┐            │ exports: CSV, Excel, JSON, Notion            │
  │ table: browse, edit, merge│◄──────────►│ pairing: QR code, name on the network        │
  │ QR code · settings · export│  loopback └──────────────────────────────────────────────┘
  └───────────────────────────┘
```

Three packages in this repository:

- `app/`: the current web app, with the backend seam.
- `server/`: a Node program (API, database, queue, pipeline). It runs alone from a terminal, which is how it is developed and tested first.
- `desktop/`: the shell around the server: window, tray, QR code, installer, updates.

### The flow

1. The phone uploads a resized photo. The server stores it and creates an item in state *waiting*.
2. The queue identifies it with the vision model. One job runs on the GPU at a time; the others wait and say so.
3. The item goes to *to check* on the phone, as today. A confident identification can skip this.
4. The server researches the confirmed model on the web and reads the pages it finds.
5. The item is *done*, or *incomplete* with the reason. Every phone and the desktop window see the change live.

## How the phone finds the desktop app

A web page cannot scan a network: browsers give pages no UDP and no service discovery. "Detection" therefore means making the first connection effortless and never asking again.

| Route | How | Works on | Notes |
| --- | --- | --- | --- |
| **QR code** (the main route) | The desktop window shows a QR code of `http://<its address>:<port>/?pair=<code>` | Every phone and browser | One scan. The phone UI is served by the desktop app itself, over HTTP. Same approach as WebMediaServer. |
| **Name on the network** | The app answers to a fixed name, for example `http://ainventory.local:<port>` | Android 12 and later, iOS, desktop | A bookmark that survives an address change. Android's resolver has handled `.local` names since November 2021. |
| **From the published page** | The HTTPS page on GitHub Pages calls the LAN server directly | Chrome 142 and later only | Chrome asks the person for a "local network" permission, then allows an HTTPS page to call a private address over HTTP. Firefox and Safari block it. A convenience, not the base. |
| **UDP beacon** | Same convention as ComfyQ and LlmOnLan, on its own group and port | Desktop apps only | For another desktop tool to find it. Useless to a browser. |

Remembering: after the first connection the phone keeps the server's address and its pairing token, and shows the server's name at the top of the app.

**A consequence of serving the phone UI over plain HTTP:** the page is not a "secure context". Taking a photo through the file picker (`<input capture>`, what the app uses) is expected to work, and IndexedDB works. What is lost on that page: installing it as a PWA, offline start, the live camera API, WebGPU. None is needed when a server does the work. To confirm on a phone in phase 1.

## The model

The desktop app talks to one OpenAI-compatible endpoint. Two ways to have one:

1. **Bundled (the default for a shared, simple install).** The app downloads llama.cpp's `llama-server` for the machine, then a vision model in GGUF with its projector, and runs it on loopback. No Python, no Ollama to install. LlmOnLan's farm already bootstraps llama.cpp this way.
2. **An endpoint that already exists.** An LlmOnLan farm, Ollama, LM Studio, or a cloud key. One address and one optional password in Settings. This is how a school that already runs a farm avoids a second GPU box.

**Which model is a measurement, not a guess.** Candidates by memory budget, taken from what LlmOnLan already runs, to be re-surveyed when the work starts:

| GPU memory | Candidate | Why it is on the list |
| --- | --- | --- |
| 24 GB and more | Gemma 4 26B | LlmOnLan's default; vision included |
| 8 to 16 GB | Gemma 4 12B | LlmOnLan uses it to read scanned pages |
| No GPU, or a small one | A sub-1B or few-billion model (VisionPsy2 850M and its class) | Runs on a laptop; the weakest option |

**The test set comes first.** Before choosing: 40 to 60 photos of real gear, with the record a person validated (the items already inventoried with Gemini are the start). Each candidate is scored on: brand and model exactly right, text read on the label, quantity, valid record, seconds per photo. The default per memory tier is whatever wins. The same set later guards against regressions when a model or a prompt changes.

## Web search

On a server the research step gets better than in the browser: no cross-origin limits, so the server can open the pages a search returns, read the price and the documentation link from the page itself, and keep a small copy of the product picture.

Search providers behind one interface:

| Provider | Install cost | Notes |
| --- | --- | --- |
| A SearXNG address | None if one exists on the network (an LlmOnLan farm hosts one) | Bundling SearXNG ourselves means shipping Python: against the "simple install" goal |
| A search API with a key (Jina, Brave, Google) | A key | Already implemented for Jina |
| Gemini with Google Search | A Google key | The current cloud route, kept as an option |
| None | Nothing | Identification only |

**A closed network has no web.** Without internet access there is no documentation or price lookup at all. The plan for that case: items are stored as *identified*, and a "research later" queue runs when the computer is online. To decide: whether the target networks are closed or only private.

## The database

One SQLite file and one folder of photos, inside a data folder the person chooses. Backing up is copying that folder.

- **Tables:** `items` (the fields of today's records, plus location, condition, serial), `photos`, `sources` (where each link and price came from, with its date), `events` (who changed what, when), `devices` (paired phones and their role).
- **Editable:** from the phone (the current item card) and from the desktop window (a table with sorting, filters, inline editing, bulk edit, and merging two rows of the same model).
- **Consultable:** a read-only catalogue page on the LAN, searchable, for people who only look things up.
- **Exportable:** CSV, Excel, JSON with photos, and the existing Notion sync as an export target. Import of a JSON backup from the current app, so today's inventory moves over.

To check before choosing the SQLite binding: `better-sqlite3` (native module, must match the shell's runtime), Node's built-in `node:sqlite` (its status in the shell's Node version), or a WebAssembly build (nothing native to package, slower).

## Access and safety

- The server listens on the LAN only. No port is opened to the internet, and nothing is sent anywhere except web searches and page fetches.
- Pairing: the QR code carries a short-lived code; the phone exchanges it for a token. Roles: *editor* and *viewer*. The desktop window lists paired devices and can revoke one.
- No TLS on the LAN. Anyone on the same network can read the traffic. Stated in the app, acceptable for a workshop network, not for a public Wi-Fi.
- Uploads are limited in size and type. The server fetches web pages on behalf of a model, so those fetches never reach loopback or private addresses.

## The desktop shell

Recommended: **Electron**, for three reasons. The server is the existing TypeScript and runs inside it unchanged. ComfyQ and LlmOnLan already set the conventions (auto-update, UDP beacon, visual language). `llama-server` is a child process either way.

The alternative is Tauri, as in WebMediaServer: a smaller installer, with the Node server shipped as a sidecar binary. To decide.

## Phases

Each phase ends with something usable. Nothing starts before the decisions below.

| Phase | Delivers | Proves |
| --- | --- | --- |
| 0 | Decisions made; the test set of photos assembled | What "good enough" means, in numbers |
| 1 | `server/` run from a terminal: database, API, photo upload, queue, pipeline against an existing endpoint. Phone UI in server mode. QR pairing. | The whole loop on a LAN, with no model to package yet |
| 2 | The desktop shell: window with the table, QR code, settings, exports, installers, updates | Someone else can install it |
| 3 | Bundled llama.cpp and model download, with the measured default per machine | No farm and no key needed |
| 4 | Server-side search and page reading; "research later" queue | Documentation and prices without the browser's limits |
| 5 | Name on the network, connection from the published page, UDP beacon, roles, read-only catalogue | Sharing with other users |
| 6 | Import from the current app and from Notion, backups, polish | Moving an existing inventory over |

## Decisions needed before phase 1

1. **Electron or Tauri** for the shell.
2. **The smallest machine it must run on.** A GPU with how much memory, or none? This sets which model tier matters.
3. **Closed or private networks.** Is internet available on the computer that runs it? This decides whether web research is core or optional.
4. **iPhone.** If phones are Android only, the Chrome-only connection from the published page matters more.
5. **Several inventories.** One per installation, or several (per room, per school) in one app?
6. **Notion.** Keep it as an export target, or drop it on the LAN version?

## What was checked, and what was not

Checked on 2026-12-03:

- An HTTPS page calling an HTTP server on a private address: allowed in Chrome behind a permission prompt, with the mixed-content exemption for private address literals, `.local` names and `targetAddressSpace`. Sources: [Chrome's Local Network Access guidance](https://developer.chrome.com/docs/modern-web-guidance/guides/security/local-network-access), [Chrome's announcement](https://developer.chrome.com/blog/local-network-access).
- `.local` names on Android: resolved by the system resolver since November 2021. Source: [Android's DNS Resolver documentation](https://source.android.com/docs/core/ota/modular-system/dns-resolver).
- LlmOnLan: its farm is stateless by design, exposes one OpenAI-compatible endpoint, hosts SearXNG as a plugin, bootstraps llama.cpp itself, and finds its clients with a UDP beacon. Source: the LlmOnLan repository (`README.md`, `docs/context/farm.md`, `docs/context/discovery.md`), read at commit `4a24edd`.

Not checked, to confirm when the work starts:

- That the file-picker camera capture works on a page served over plain HTTP from a LAN address, on Android and on iOS.
- Whether Chrome on Android shows the local-network permission prompt the same way as on desktop.
- Which vision models are the best per memory tier at that date, and their speed on real machines.
- Whether an LlmOnLan farm's SearXNG can be queried by another program on the LAN.
- The state of Node's built-in SQLite in the shell's runtime.
