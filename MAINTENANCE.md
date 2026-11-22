# S.M.P. News: Maintenance Guide

How to keep the site running and fix common problems without an AI agent. Every build step adds to this guide.

## How the site works (at a glance)

There is no server and nothing runs on the owner's PC. Every hour:

1. **Cloudflare** (Worker `smp-news-scheduler`, cron `47 * * * *`) asks GitHub to start the **Edition** workflow. Overnight (midnight to 6 am Sydney) it runs once, at 03:47 (00:47 Perth in summer). GitHub's own timer also starts it five times a day at :17 as a backup, and any push of code or config starts it too.
2. **GitHub Actions** (a fresh `ubuntu-24.04` machine, free because the repo is public) runs `npm run edition`:
   - reads every enabled outlet's own RSS feed listed in `config/sources.json` (never Google News; outlets whose terms forbid it are switched off);
   - tidies and de-duplicates the items, drops anything in `config/blocklist.json`;
   - groups reports of the same event into stories (word overlap; no AI), counts independent owners, assigns sections, ranks;
   - picks a free-licensed photo for every shown story (Gemini free tier suggests what to look for; Wikipedia, Wikimedia Commons and Openverse supply the photos; answers cached a week in GitHub's cache);
   - writes plain HTML pages to `dist/`. A build with fewer than 10 multi-source stories fails on purpose.
3. **GitHub Pages** publishes `dist/` at `https://thesmpnews.com`. **Cloudflare DNS** points the domain at GitHub Pages; GitHub provides the HTTPS certificate. If a run fails, nothing is published and the previous hour's site stays up.

The site shows headlines, sources, coverage bars and photos. AI-written summaries are not live yet (they will use the paid Gemini key only as a last resort; see "Google AI billing" below).

### Services used

| Service | Used for | Account | Cost |
|---|---|---|---|
| GitHub (`GeoFlashModelling`) | Code, workflows (Actions), hosting (Pages), secrets, private state and notes repos | Owner, 2FA on | Free (public repo) |
| Cloudflare | Domain registration (`thesmpnews.com`), DNS, the hourly timer Worker, Email Routing (`admin@` and `corrections@` forward to the owner's inbox) | Owner, 2FA on | Domain ~US$10/yr; Worker and Email Routing free |
| Google AI Studio / Google Cloud | Gemini API: free project for photos; separate paid project (billing linked, A$100/month cap) for future summaries | Owner's Google account, 2FA on | Free tier; paid project pay-as-you-go |
| Wikipedia, Wikimedia Commons | Free-licensed photos (hot-linked, credited) | None (anonymous API) | Free |
| Openverse | Free-licensed photos, mostly Flickr (credited) | None (anonymous API) | Free |
| News outlets' RSS feeds | Headlines and short descriptions, linked back | None | Free |

## Where things live

| What | Where | Visibility |
|---|---|---|
| App code (this repo) | `github.com/GeoFlashModelling/smp-news` | Public |
| Pipeline state (stories, clusters) | `github.com/GeoFlashModelling/smp-news-state` | Private |
| Project notes, plans, cost logs | `github.com/GeoFlashModelling/smp-news-workspace` | Private |
| Local working copy | `D:\Cursor Projects\SMP_News\app` (inside the workspace folder) | — |

The workspace folder ignores `app/`; this repo has its own git history. Commit and push app changes from inside `app/`.

## Run an edition locally

```
cd "D:\Cursor Projects\SMP_News\app"
npm install
npm run edition
```

## Secrets and tokens

| Secret (in `smp-news` → Settings → Secrets and variables → Actions) | What it is | Expires |
|---|---|---|
| `STATE_REPO_TOKEN` | Fine-grained token `smp-news-state-writer`: Contents read/write on `smp-news-state` only | **6 Nov 2027** |
| `GEMINI_API_KEY` | Google AI Studio key "SMP News (GitHub Actions)", free tier, no billing attached. Used for summaries, the daily quiz and fun facts, and `npm run cluster-eval`. Manage at aistudio.google.com → API keys. If it leaks: delete it there, create a new one, update this secret | No expiry |
| `CF_AI_TOKEN`, `CF_ACCOUNT_ID` | Cloudflare API token "SMP News picture check (GitHub Actions)" (Workers AI Read and Edit only, created 21 Nov 2026 under My Profile → API Tokens) and the account ID, for the front-page photo check. If leaked: delete the token in Cloudflare, create another from AI → Workers AI → Use REST API, and run `gh secret set CF_AI_TOKEN` | No expiry |
| `GEMINI_PAID_API_KEY` | Google AI Studio key "SMP News Paid (GitHub Actions)" on the separate project "SMP News Paid", which has billing. Used only when summaries are on, as a last resort for front-page stories whose free attempts all failed or ran out; the code stops at about A$3.20 a day (see "AI summaries" below). Same leak steps as above | No expiry |

### Google AI billing (pay-as-you-go, capped)

Billing is on a **separate** Google project ("SMP News Paid") because turning billing on moves a whole project off the free tier; the free project behind `GEMINI_API_KEY` has no billing and can never charge. No monthly fee; you pay only for paid-key requests, plus GST, charged to the card on the Google billing account. Google's US$300 welcome credit does not cover the Gemini API.

- **Hard cap:** aistudio.google.com → Spend → monthly spend cap **A$100** on "SMP News Paid". When reached, Google pauses the paid key until the next month (Google says up to ~10 minutes of overrun is possible). Change it there.
- **Email alerts:** console.cloud.google.com → Billing → Budgets & alerts → "SMP News Gemini monthly" (A$100/month): emails at 50%, 80% and 100% of actual spend, and when the month is forecast to reach 90%. Alerts only; they don't stop anything. Costs can take up to a day to appear.
- **See spending:** AI Studio → Spend, or Cloud console → Billing → Reports.
- **Stop all paid use at once:** delete the `GEMINI_PAID_API_KEY` secret, or unlink billing from "SMP News Paid" (Billing → Account management). The site keeps working on the free tier.

### Renew `STATE_REPO_TOKEN` (before it expires)

1. GitHub → your avatar → Settings → Developer settings → Personal access tokens → Fine-grained tokens.
2. Open `smp-news-state-writer` → **Regenerate token** → pick a new expiry (up to 1 year) → copy the token.
3. In `smp-news` → Settings → Secrets and variables → Actions → `STATE_REPO_TOKEN` → **Update** → paste → save.
4. Run the workflow manually (Actions tab → workflow → **Run workflow**) and check it goes green.

If the token ever leaks, click **Delete** on the token page immediately, then create a new one with the same settings.

### The hourly timer (Cloudflare Worker `smp-news-scheduler`)

GitHub's own scheduled runs are often delayed or skipped, so a small Cloudflare Worker (`scheduler/`, free plan) starts the Nightly report at 9:30 pm Perth time (see Email below) and the Edition workflow at :47 past every hour, except overnight: between midnight and 6 am Sydney time it runs once, at 03:47 (`NIGHT_HOURS` and `NIGHT_RUN` in `scheduler/worker.js`). Besides the report's `REPORT_TOKEN` and `REPORT_TO`, it holds `GH_TOKEN`: the fine-grained token `smp-news-scheduler` (Actions read/write on `smp-news` only), **expires 6 Nov 2027**. GitHub's own timer still runs five times a day at :17 (Australian daytime) as a backup.

- **Check it is running:** Cloudflare dashboard → Workers & Pages → `smp-news-scheduler` → Metrics (one invocation an hour), or the Actions tab shows Edition runs marked "Manually run" each hour.
- **Renew the token:** GitHub → Developer settings → Fine-grained tokens → `smp-news-scheduler` → **Regenerate token** (custom expiry, up to a year) → copy. Then, without pasting it anywhere else:
  ```
  cd "D:\Cursor Projects\SMP_News\app\scheduler"
  Get-Clipboard | npx wrangler secret put GH_TOKEN
  Set-Clipboard " "
  ```
  (`npx wrangler login` first if asked.) The secret applies immediately; no redeploy needed.
- **Change the time or code:** edit `scheduler/wrangler.toml` or `scheduler/worker.js`, then `npx wrangler deploy` from `scheduler/`. A new schedule can take up to 15 minutes to start firing.

### The picture desk (`desk.thesmpnews.com`)

A private page, not linked from the news site. It shows the live headlines and pictures. Mark one or many, then press **GO — next edition** (the hourly run replaces them) or **GO — replace now** (one edition starts immediately and replaces the whole batch). Login is an email code from Cloudflare Access, and only `admin@thesmpnews.com` is accepted. The worker also checks that login before it saves anything.

One-time setup, from `app/scheduler` after `npx wrangler login`:

1. GitHub → Developer settings → Fine-grained tokens → new token on `smp-news` only, with **Contents: Read and write** and **Actions: Read and write**. Then `Get-Clipboard | npx wrangler secret put DESK_TOKEN` and clear the clipboard. Leave `GH_TOKEN` as the Actions-only scheduler key.
2. Cloudflare Zero Trust → Access → Applications → Add a self-hosted application for `desk.thesmpnews.com`. Set the login method to **One-time PIN**. Policy: Include, Emails, `admin@thesmpnews.com`.
3. From that application, copy the team domain (the host that ends in `cloudflareaccess.com`, without `https://`) and the application Audience tag. Then:
   ```
   npx wrangler secret put ACCESS_TEAM
   npx wrangler secret put ACCESS_AUD
   ```
4. `npx wrangler deploy` from `scheduler/`. That attaches `desk.thesmpnews.com` to this worker. Open the name, take the email code, and the picture list appears.

## Automatic checks

- **CI** (`.github/workflows/ci.yml`) runs the type check and a test edition on every push. A red cross on a commit means something broke.
- **Dependabot** opens at most one grouped pull request per month for npm packages and one for GitHub Actions. Merge them if CI is green.
- **Secret scanning with push protection** blocks any push that contains a recognisable password or token.
- **Edition** (`.github/workflows/edition.yml`; stories, then four picture machines at once, then build and deploy) builds the site from live feeds at :47 past every hour, started by the Cloudflare timer above (and on every push that changes code or config) and publishes it to GitHub Pages at `https://thesmpnews.com`. If a build fails (for example fewer than 10 stories covered by two or more owners), nothing is deployed and the previous edition stays up. To rebuild now: Actions → Edition → **Run workflow**.
- **Snapshot (step 0.7)** (`.github/workflows/snapshot.yml`) captures every feed's items hourly into the private `smp-news-state` repo (`snapshots/step-0.7/`) until `SNAPSHOT_UNTIL`, then does nothing. `runs.csv` there records how late each scheduled run started (only 4 of ~24 scheduled runs happened, 12–50 minutes late, which is why the Cloudflare timer exists). The window ended 8 Nov 2026 and the workflow was disabled on 11 Nov. Run one locally with `npm run snapshot` (writes to `.cache/snapshots/`).

## Recipes

### Take a story or link down

Edit `config/blocklist.json` on GitHub (the mobile app works): add the article link to `urls`, or a distinctive part of its headline to `phrases` (case-insensitive). Commit to `main`; the Edition workflow rebuilds the site within a few minutes. Remove the entry later if it was a mistake.

### Fix a wrong picture

Pictures (`src/images/`, all free-licensed, never from news sites) are chosen by a small open model, `qwen3.5:4b`, that Ollama runs on the edition's own GitHub machine. It is free, and nothing is sent anywhere else (`src/images/ollama.ts`; the `Start the picture model` step in `edition.yml`). Four machines choose at once, each taking every fourth story (the `pictures` jobs in `edition.yml`; this repository's GitHub machines are free). Each works on two stories at a time, so one waits for Commons while the model reads the other. The `build` job then merges their choices (`src/images/merge.ts`), keeping a file for the first story in reading order when two machines chose it. `selectPhotos` in `src/images/select.ts` does the choosing. Front-page stories go first, then the rest of the shown stories:

1. A photo already held for the story stays while the story is still about what it was found for and it still passes the checks below.
2. A quiet death (not a shooting, stabbing or murder) gets a portrait or a medical photo (see below).
3. Otherwise the model reads the written headline and up to three reports from outlets that allow AI use, and writes up to three short searches. A search with a capitalised word the story does not contain is dropped, and so is a person's name on a death, court or crime story (`safeSearches`). Each search is a proven file from the photo library, a Wikipedia lookup, or a Commons then Openverse search.
4. The things the story names are offered too (see "Named things" below): their photos first, then the people named in two reports, or in the headline of a story's only report (`namedEnough`; not on a death, court or crime story), then whole states and countries last.
5. Up to eight safe photos are put to the model, and it picks one or none. "A wrong photo is worse than none."
6. No pick leaves the section artwork. The story is not asked again for 3 hours unless new reports join it (`nopick:` in `.cache/images.json`). Raise `PICKER` in `select.ts` when the choosing changes, so stories refused by the older picker are asked again at once.

When the model says none, cannot answer, or the photo check refuses its picks, the story takes the photo of something it names whose pixels best match its first line (the written headline, or a report from an outlet that allows AI use). CLIP, an open image-and-text model (`src/images/clip.ts`, about 150 MB, kept in `.cache/models` between runs), scores that match on the picture machine itself; below 0.20 (`NAMED_MATCH`) the photo is not used. Measured 21 Nov on 126 front-page stories: 48% with a photo against 38% without this, and no pick changed on a second try. The model reads only file names and was refusing exact photos (Barnaby Joyce, the SpaceX Dragon capsule, Melbourne's city centre for a CBD stabbing). `CLIP=off` turns the scoring off; whole states and countries are then left out. A story no outlet lets AI read takes the first fitting photo of something it names (never a whole state or country). No model reads its words for that: they are only matched against Wikidata's names.

**Police stand-ins (`src/images/standin.ts`, 21 Nov 2026, owner: a severe crime gets a vague photo, never none):** a crime, court or road-death story that still has no photo takes a police vehicle of its own force: the one state, territory or New Zealand its headlines name, else its local section. A story naming another country, or two forces, gets none. The photos come from each force's Wikimedia Commons category (`POLICE`; listed once a week). Each story tries the files in its own fixed order, and stand-ins are given out after every story has chosen, in reading order, so the same story keeps the same file. CLIP must see a police car clearly ahead of a parade, protest, boat, aircraft or motorbike (`looksLikePolice`), which keeps out police boats and pageant floats. A stand-in skips the Cloudflare photo check: that check asks whether the photo shows the story, which a stand-in never does by design. On the live run of 21 Nov it refused every police car and used up each machine's looks. A stand-in is held so it reaches the published page, but the picture machines look for a real photo first every edition. Measured 21 Nov: 12 more front-page stories with a photo (58% in all), no pick changed on a second try. Tasmania's category has only two files; add a force by adding its category.

**Related photos (`src/images/ladder.ts`, 21 Nov 2026, owner: every story gets something related, not necessarily the event):** a story that found no photo of what it names takes a photo of its topic or place. In order: its parliament (politics), its topics (`TOPICS`: words in its headlines; sport first), the towns and cities it names, the states and countries it names, then its own state or New Zealand. Each pool is a set of hand-sorted Wikimedia Commons categories, topped up from their first subcategories when small. A place uses "Skylines of …", "Landscapes of …" and its own category from Wikidata. A crime story tries its police vehicle, then only a court or its place. No headline-word rule, picture model or photo check applies; CLIP only refuses portraits, maps and pages of text. Each story takes files in its own fixed order, so the pick is stable. Measured 21 Nov on a replay: 118 of 126 front-page stories with a photo (94%), no pick changed on a second try. Add a topic by adding a line to `TOPICS` with its words and categories, then run `npm run build-pools -- "<subject>"` and commit `config/photo-pools.json`.

**Ladder rules tuned on the live front page (21 Nov 2026, owner: fix the rules, not the stories).** Each fix is general; a test in `src/tools/image-select-test.ts` keeps the example that showed it.
- *Courts* are the story's own state's or New Zealand's court houses (`COURTS`), only for a crime story or one whose headlines name a court; a story elsewhere (a Mexican cartel arrest) gets no court. "Human trial" and "clinical trial" are not court words.
- *Crime:* the legal-risk check alone (it also reads summaries, and flagged an album review and a painting auction) no longer makes a story a crime story; a headline must name a court or a crime (`isCrimeStory`). A violent crime shows its court, place or police vehicle, and its topic only as a last resort, never a school, hospital or shop (`NOT_FOR_VIOLENCE`); another crime (a database hack) may show its topic after its court and towns.
- *Topics* are ranked by how many of their words the headlines use ("SA Health worker… patients" is Health, not Work). Added: Elections (democracy sausages, ballot boxes), Earthquake (seismometers), Astronomy (observatories, telescopes), Performing arts (ballet, theatres), cricket words (T20I, bowlers, sandpaper, SCG…). "Trains" alone, "series", "season" and "nuclear" alone no longer pick Rail, Television or Energy.
- *State politics:* a story about a premier or a state election takes its state's parliament, and the Elections pool when no state is named, never Canberra's.
- *Places:* a country or state shows only its skylines and landscapes (its own category holds anything, such as police at a rally), and CLIP refuses crowds and police in place photos. A national story ("Australia-wide rallies") falls back to Australia, not the outlet's state.
- *Pool photos:* none taken before 2005 or from library archives; CLIP must prefer the pool's subject to a map, diagram, chart, drawing, old black-and-white photograph and, for pools of things, the outside of a building, and must see "a photograph" rather than "a diagram, chart or drawing on a white background" (a diagram that names its subject fooled the first check). Pools below about 12 photos (Rugby union, Netball, Space, Economy, Tourism, Hobart's parliament, Northern Territory courts) need more categories.
- *Royals* keep their title in the name ("Princess of Wales", "King Charles") and are matched to the person through Wikidata's aliases, only when famous and their own name is in the story: Catherine, never Diana.

**Mixed stories (`src/lib/apart.ts`, 21 Nov 2026, owner: stories must never be mixed):** when the writer's headline or first sentence says the reports are unrelated or separate events, the write-up is never shown and every pair of the story's reports is kept apart for four days (`.cache/apart.json`, kept between runs by GitHub's cache). From the next edition grouping splits them, each report joining the first part it may join. The edition log says how many mixed stories were found and split.

**Incidents kept apart (`src/lib/cluster.ts`, 22 Nov 2026):** every stabbing shares the word "stabbing", so incident reports are told apart by place and outcome. A crime or accident headline that names no place takes its place from the start of its own description ("…West Yorkshire Police confirmed"), so a stabbing abroad doesn't join a Melbourne one (outlets that bar AI use are not read). A report saying the victim died doesn't join a story whose reports only say the victim is in hospital or fighting for life: the fatal Melbourne CBD stabbing and the afternoon one are two stories. A round-up saying both ("One dead, one critical") can join either. "Attempted murder" is not a death. If a victim dies later, the story can be split for a few hours until a report mentions both. The writer's "separate stabbing incidents" or "in Melbourne and West Yorkshire" also counts as a mixed story (`apart.ts`).

**Medical trials are not court trials (`medicalTrial` in `src/images/standin.ts`, 22 Nov 2026):** "Farmer hopes MND trial could give her more time" showed a Queensland police car. When any report's headline or description calls it a clinical, drug, vaccine or human trial, or names a disease or treatment just before "trial", the word "trial" makes neither a crime story nor a court photo.

**Weekly review (`npm run picture-check -- --run <id>`):** the report groups the front-page stories on a related photo, police vehicle, logo or none by pool and reason, with their headlines. Read it for rules rather than stories: a story in the wrong pool means a missing or over-broad topic word or the wrong place; a pool with poor photos means changing its categories (and `npm run build-pools -- "<subject>"`).

**Saved pools (`config/photo-pools.json`, 21 Nov 2026):** the topic, parliament and home-state pools are listed and checked by CLIP once on this computer (`npm run build-pools`, about half an hour, up to 40 photos a pool) and committed, so an edition asks Commons nothing for them; on the first live run four machines listing them at once were refused (HTTP 429). It also writes `.cache/photo-pools.html`, every pool's photos on one page: delete a bad photo from the JSON file, or change the topic's categories and rebuild that pool. A place a story names (a town, a state abroad) is not in the file and is still listed live, cached a week. Rebuild every month or two so new Commons photos come in.

**Photos are kept while a story runs (owner, 21 Nov 2026, choice B):** once a story has any photo (its own, related, police vehicle or logo) it keeps it every edition until the story leaves the site, so only new stories search. The one exception: a front-page story showing a related photo, police vehicle or logo tries once more for a real photo of its own when it gains reports (`heldGrew` in `src/images/select.ts`; the report count is saved with the held photo as `reports`). A photo held before counts were saved (22 Nov 2026: Princess Catherine kept the Health pool though three headlines named her) has its one retry too. A real photo is still checked each edition and dropped when the story moves on from it (`stillAbout`) or it is flagged. Before this, the picture machines searched again every hour for every story showing a stand-in, about 300 stories, and the result could change hour to hour.

**Restoring the setup before 21 Nov's changes:** the live setup before the two changes above is tagged `restore-pre-keep-photos` (commit `8a3af3f`): every story with a stand-in searched again each edition, and the pools were listed live from Commons. To go back to it entirely: `git revert --no-edit restore-pre-keep-photos..main` and push (an edition follows). To undo only the keeping, delete the `grew` line and put back `minutes <= 0 &&` in place of `!(minutes > 0 && grew && front.has(story.id)) &&` in the held stand-in test in `src/images/select.ts`. To undo only the saved pools, delete `config/photo-pools.json` (the pools are then listed live again).

**Logos (`entityLogos` in `src/images/wikidata.ts`, 21 Nov 2026, owner: a photo first, the logo only when no photo is found):** any other story still without a photo takes the Wikidata logo of the company, product, index or team it is about. The name must be in two report headlines (or the written headline), the most named goes first, and a political party's logo is never used, because it would take a side in an election story. It goes through the same vision check and stand-in post-pass as police vehicles, and is held the same way. The site shows a logo whole on white (`.logo` in `assets/site.css`), never cropped or blurred. Measured 21 Nov: 4 more front-page stories with a photo (61% in all), no pick changed on a second try.

The publishing run (the `build` job, no picture time) only keeps what the picture machines chose: held photos, stand-ins and death-story photos. It looks up nothing new.

The picture model is given up for the edition only after three failed calls in a row (`FAILURES_BEFORE_DOWN` in `ollama.ts`): a slow first load used to time out the first two calls and leave every story without the model.

**Named things (`src/images/wikidata.ts`, 21 Nov 2026):** the names in a story's headlines (runs of capitalised words, without titles such as "Dr", dates, or a lone word that opens a sentence) are looked up on Wikidata (free, no key; a few large queries per machine, answers kept a week in `.cache/images.json` as `wd2:`). Each name is matched to the item that best fits the story: description words shared with the headlines, how widely the item is known (Wikipedia languages), and Australian items for Australian stories. Names, years, species, films and other things that are not a subject are skipped; a person must be named in full and fit the story; one word ("Millennium") must fit the story, be famous, or be an Australian place or organisation in an Australian story. The item's own photo (Wikidata's image, a camera JPEG) is then offered. It skips the headline-word and person-name checks below, since it was matched to the story by name; every other check still applies.

Two wrong-item rules (22 Nov 2026). A historical country (Wikidata type Q3024240) is never a subject: "Poland" had matched the Polish–Lithuanian Commonwealth because its description shared "Eastern Europe" with the story, and "Japan" the Tokugawa shogunate. A one-word name that is also a family name on Wikidata ("Trump", "Graham") is a person named by surname, so only a place, a famous item (50+ Wikipedia languages), or a business (a logo or a company word in its description: Myer, Lavazza, Dyson) may stand for it. Before this, "Trump" matched William Hogarth's pug. Measured on two editions (3,347 stories): 24 changes, all right. Nine historical states gave way to modern countries (Poland, Russia, Germany, Scotland), and four wrong things were dropped (the pug, "Graham", "Blue", "Link"); companies and animals in the news (Fiona the hippo) were kept.

A photo is only offered when it is a real camera JPEG, not a graphic, logo, map or strip (`realPhoto`), and is wide enough to show. Its title must share a real word with a headline or caption (`sharesWord`). It must not be a person the story does not name (`otherPerson`), nor any person on a court or crime story. It must not be somewhere the story is not about (`shotElsewhere`, below). It must not be flagged, already on the page, or shown once before for that subject on another story. A file too small or old to store (`canStore`) stays held on the story that first showed it, edition after edition (`heldBlocked`), and is never offered to another story. Until 21 Nov it was dropped after one edition, so a story lost its photo the next hour. Two stories never share a file.

Each machine's model has 10 minutes an edition (`PICTURE_MINUTES` in `edition.yml`), at about 5–6 seconds a call on GitHub's 4-core machines. A story takes two calls, so the four machines look at roughly 200 stories an hour: front-page stories fill first and the rest fill in over the following hours. If Ollama fails to start, or a picture machine fails, the edition still publishes: held photos stay and those stories are tried again next edition.

Front-page photos are also looked at by a vision model before they are shown (`src/images/look.ts`), because the picture model only reads file names and descriptions. It runs on Cloudflare Workers AI's free daily allowance (Llama 4 Scout, with Gemma 4 standing in when Llama cannot answer), at most 8 looks per machine per edition, and each answer is kept for a week. Each look uses about 30 of the 10,000 neurons Cloudflare gives free each day from midnight UTC (8 am Perth); usage shows under AI → Workers AI in the Cloudflare dashboard. A photo it refuses is not used for that story; the picture model picks again from the rest, or the story waits for the next edition. Every refusal is written to the picture machine's log ("Photo check refused ..."). A held front-page photo from before the check started is looked at once too. If Cloudflare cannot answer, the picture model's choice stands. The account is on Cloudflare's free Workers plan, which stops answering when the day's allowance is used up and never bills; upgrading to Workers Paid would make use beyond the allowance billable.

**Right place (owner, 11 Nov 2026: a US federal building appeared on an Australian story):** `shotElsewhere` in `src/images/place.ts` refuses a photo of a place when:
- its camera position (from the file's GPS data on Commons) is abroad and the story isn't about abroad (World section, or names another country, the US or the UK);
- it was taken in New Zealand and the story doesn't mention New Zealand, or in Australia for a New Zealand story that doesn't mention Australia;
- its title names a country, US state or major foreign city (`CITY_COUNTRY`; add cities as they turn up) the story never mentions, or an Australian state the story doesn't name while naming others (a Darwin court on an Adelaide trial). Canberra is exempt.

Things and animals (a koala, rugby goalposts) can come from anywhere: the camera-position test only applies to photos of buildings and places (`BUILT`). A caption that names a different species, or an island the story does not name, is refused (`wrongAnimal`, `farIsland`). The edition log counts refusals (`refused as elsewhere N`).

**Measure the pictures (`npm run picture-check`, 21 Nov 2026):** every picture machine records why each story has its photo or none, and where searches and photos were lost (`trace` in its `result.json`; the publish log sums the reasons). The tool reads the newest edition from GitHub (the GitHub CLI downloads its files, kept a day) and writes `report.html` with every front-page story, its photo and the reason, for the owner to review. `--replay` chooses again with this computer's code from an empty photo library (Ollama must be running here with the picture model), and `--twice` counts the stories whose pick changed between two tries. Every picture change is measured with it before it goes live. A replay on this computer has no Cloudflare photo check (its token is only on GitHub), so it overstates: on 21 Nov the replay reached 61% while the live edition, where the check refused 19 of 21 front-page photos, published 27%. Read the live edition's census after every change too. Options are listed at the top of `src/tools/picture-check.ts`.

**Photos are served from the site (`src/site/host-photos.ts`, owner, 22 Nov 2026: some pictures took long to load):** the photos used to be linked from Wikimedia, whose servers near Australia keep a little-viewed file only briefly. On 22 Nov 30 of the 157 home-page photos took 6 to 11 seconds (cache misses in Singapore) and two failed. The publishing run now copies each shown photo, and the lead's large version, into `.cache/photo-files` (kept between editions by the workflow cache `photo-files-`) and publishes it under `photos/`, served by GitHub Pages' CDN. Each address has a fixed file name, so a photo is fetched once while it is shown; files unused for 4 days are deleted. Fetching has 2 minutes an edition (`PHOTO_HOST_MS`); a photo not fetched in time stays linked to Wikimedia and is fetched next edition. The photo records, the library and `review.json` keep the original addresses, so flags work as before; only the page HTML uses the copies (`useHostedPhotos` in `render.ts`). The publish log says "Photos hosted with the site: N/M" and, under it, why the rest were not fetched. From GitHub's machines Wikimedia answers "429 Too Many Requests" after 100 to 250 photos, and Flickr refuses them all (403). A host that answers 429 is left alone until the next edition. Front-page photos are fetched first, so the cache fills over a few hourly editions; after the second edition 145 of the 177 home-page photos came from the site. To go back to linking, remove the `hostPhotos` lines in `publish` in `src/edition.ts`.

**Photo credits (owner, 10 Nov 2026: credits cluttered the small pictures):** only the story page shows the credit, under its photo. Cards and list pictures that open our story page show it as a tooltip; a picture beside an outlet's headline (which opens the outlet, not our page) links to the photo's file page, which credits it. The licences (CC BY, CC BY-SA) allow crediting "in any reasonable manner", including by linking to where the credit is. Keep one of these for every picture.

**Except stories about someone's death** (owner, 10 Nov 2026): a photo of anybody else could be taken for the person who died, so these show a hand-picked medical photo chosen by the cause the reports give. The one exception is a famous person when we are certain the photo is theirs: the headline names them in full, and Wikipedia has an article with exactly that name and a free lead photo. On top of that, either the age in the reports matches the birth year on Wikipedia, or Wikipedia's description shares a describing word with the reports ("comedian", "actor"). A mismatched age always means the medical photo (`deceasedName`, `confirmedPerson` in `src/images/death.ts`). Injury, crash, fall or drowning gets a St John ambulance; cancer, a radiotherapy machine; heart attack or stroke, a vital signs monitor; anything else, a stethoscope. A story counts when its headline, or most of its reports' titles, say someone died, died at an age, passed away, or is mourned, or that a person was killed, found dead or in a fatal incident ("Man dead, another arrested") (`isDeathStory`, `MEDICAL` in `src/images/death.ts`). Court cases don't count. A shooting, stabbing or murder is pictured like any other story (`violentDeath`). "Death toll" disaster stories don't count and keep their usual photo.

**People:** anyone may be shown, living or historical, except the notorious: people Wikipedia describes as a dictator, terrorist, mass murderer, serial killer, war criminal etc., plus a short list in `NOTORIOUS_PEOPLE` whose descriptions don't say so (Stalin, Mao…). After 100 years they may be shown too (a bushranger, Jack the Ripper). Owner's rule, 10 Nov 2026 (`notToShow` in `src/images/wikimedia.ts`). Court and crime stories never show a person: a file photo next to an allegation can wrongly suggest who is accused.

**Names in Title Case headlines (`isTitleCase` in `src/images/wikidata.ts`, 22 Nov 2026):** in a Title Case headline every word is capitalised, so a capitalised word counts as a name only when another headline uses it mid-sentence. A headline is Title Case only when none of its ordinary longer words is lower case (`MINOR_WORDS` such as "with" and "after" may be). Before, 60% capitals was enough, so a sentence full of names ("Bo Derek and John Corbett adopted Gene Hackman's dog", "Prime Minister Anthony Albanese meets with President Xi") lost every name. Measured on the 22 Nov edition: 69 of 2,443 headlines changed to sentences, all correctly. Together with the one-report rule above, 4 front-page stories gained the right people to offer and none lost any.

**Held photos and the library (`.cache/photo-library.json`, `src/images/library.ts`):** a good photo is held for its story, so it doesn't change hour to hour, and proven for its subject, so another story about the same thing reuses it without searching. Flags reject a file for that subject. To make every story choose again, empty the library cache; to throw away every cached search too, bump `RULES_VERSION` in `src/images/cache.ts`.

Maps are refused, including locator maps whose file names run place names together ("ChinaDaqingLindian.png") and map projections (`NOT_A_PHOTO` in `src/images/wikimedia.ts`). "Mourns" makes a death story only when a person or a loss follows ("Nation mourns Dai Henwood"), not "mourns 'race to the bottom'".

Search filters drop event photos (riots, crashes, rubble, matches…), people, scans and AI images, and Commons photos taken before 2005 (`OLDEST_YEAR` in `src/images/search.ts`, read from the file's "date taken"). The edition log counts `subject or place`, `medical` and `refused as elsewhere`, and the model's calls and seconds per call.

Lookups and searches are cached for 7 days (`.cache/images.json`, kept between runs by GitHub's cache). Each run is capped at 300 Commons and 60 Openverse searches; one Openverse failure ends Openverse for that run.

- **Wrong picture on a story:** open `desk.thesmpnews.com`, mark the pictures, and press GO. The same list can be written by hand in `flags/photo-flags.json` (`story` is the `/story/<id>/` address, `file` is the picture address). A save of that file does not start an edition. The next edition drops each flagged photo and will not use that file again for the same subject. A search photo titled as a person the story never names is still refused by `otherPerson` in `src/images/search.ts`. Add the headline to `config/blocklist.json` only if the story itself must go.
- **Change a medical photo:** find the file on commons.wikimedia.org, check its licence is CC BY, CC BY-SA, CC0 or public domain, and put its exact file name (without `File:`) in `MEDICAL` in `src/images/death.ts`.
- **Change the picture model:** set `PICTURE_MODEL` in `edition.yml`, and the model name in the `ollama pull` line and the cache key above it. A larger model reads better but is slower on GitHub's machines.

### A story shows the section icon instead of a photo

No hint matched a free photograph that passed the checks, so the page uses the section drawing. A section symbol is not used to fill the gap. To replace a wrong photograph, add a flag as above. A good photograph is kept on the next edition and is not searched again.

### How the front page is built

In the reader's order (`frontPage` in `src/lib/stories.ts`, layout in `renderFront` in `src/site/render.ts`):

1. **Facts strip**: "On this day" (changes at midnight Perth time; an Australian anniversary when Wikipedia has a peaceful one, never a grim one) and "Fun fact" (a Wikipedia "Did you know…" fact, a different one each hourly edition). Many of those facts only interest fans of a niche (owner, 11 Nov 2026: "a bit boring"), so once a Perth day one free Gemini request picks the 24 most surprising for a general Australian reader (`RANK_SYSTEM` in `src/lib/facts.ts`, kept in `.cache/facts.json`); without it, a word score favours records, firsts, animals, space and Australia and drops athletes, songs, roads and ships. Both from Wikipedia under CC BY-SA 4.0, credited on the page; `src/lib/facts.ts`. If Wikipedia can't be reached the box is simply left out.
2. **Top stories (what's hot)**: 10 stories (the lead plus a full 3-by-3 grid; `TOP_STORIES`; when there is no closing "And finally" story, one more top story takes its place) covered by 2+ owner groups, ranked by how many major Australian outlets (`agenda: true`) run them and how high they sit on ABC's Top Stories list (feeds flagged `top: true` must be in homepage order, not newest-first). 2 slots go to Local WA, up to 5 to Local WA + Australia + Politics; one science slot; world stories capped at 3, sport 2, entertainment 1, New Zealand 1, and at most 1 celebrity/reality-TV gossip story (`GOSSIP` words).
3. **Also in the headlines**: 3 single-outlet stories in the first 6 of a top-stories feed.
4. **Local WA, Australia, New Zealand, World** blocks. A story goes to New Zealand when at least 30% of its reports name a New Zealand place or leader (`NZ_PLACES` in `stories.ts`) and they name New Zealand more often than Australia; New Zealand outlets' feeds are labelled `new-zealand`. NZ sources (Nov 2026): RNZ, 1News, Stuff, Newsroom, Otago Daily Times, NZ Herald (headline only). A story goes to Local WA when at least 30% of its reports name a WA place (`WA_PLACES`; a bare "WA" from an American outlet is Washington state and doesn't count). The WA outlets' feeds (PerthNow, The West, Community News, Business News, Mandurah Mail, ABC WA) are labelled Local WA but also carry national news, celebrity gossip and eastern-states sport, so their Local WA label counts only when the report names a WA place or its web address is a WA local page (`WA_PATH`: PerthNow `/wa/` and `/community-news/`, WAtoday `/national/western-australia/`, The West's regional mastheads); otherwise the address decides (`PATH_SECTIONS`: `/entertainment/`, `/sport/`, `/business/`, `/news/world/`), then the feed's other labels, then Australia (`itemSections`). A WA town missing from `WA_PLACES` can send a WA story to Australia: add it there. For any report whose feed is labelled only with places (World, Australia, Local WA), a topic folder in its web address decides instead (`TOPIC_PATHS`: `/sport/`, `/sports/`, `/celebrity/`, `/movies/`, `/books/`, `/business/`, `/technology/`, `/science/`; not `/tv/`, where the Independent keeps news videos), so an outlet's world feed no longer files its tennis, celebrity or company news under World. New Zealand outlets' feeds are left alone: their business stories stay in New Zealand.
   **Local news for every state (owner decisions 5–6 and 8 Nov 2026; built 12 Nov):** the front page carries a local block for each state and territory (`local-nsw`, `local-vic`, `local-qld`, `local-sa`, `local-tas`, `local-act`, `local-nt` beside `local-wa`); `site.js` shows the reader's one and points the menu's "Local" link at its section page. The state comes from the reader's last choice (saved in their browser as `smp-state`), else their device's time zone (`STATES` in `src/site/html.ts`; Canberra devices report Sydney time, so ACT readers choose it with "Change"), else WA. "Use my location" asks the browser for the position and works out the state on the device from rough borders (`stateAt` in `assets/site.js`; twin border towns like Tweed Heads/Coolangatta can come out on the wrong side); nothing is sent anywhere. Without scripts the site shows Local WA, as before. A story goes to another state's section when at least half its reports name that state's places, leaders or institutions and no other state is named as often (`STATE_PLACES`, `STATE_SHARE` in `stories.ts`; names shared with other countries or federal politics are fenced off: Newcastle United, Victoria Beckham, Victorian-era, Charles Darwin, Palmerston North, bare "Canberra"). Add a town to its state's list when a local story lands in Australia. Sport stays in Sport: a story mostly from sport pages or sport-only feeds is never local. The other states' local feeds (the ABC's Sydney, Melbourne, Brisbane, Adelaide, Hobart, Canberra and Darwin feeds; Tasmanian Times, Pulse Tasmania, Star Weekly, Newcastle Weekly) are trusted unless a report names another state and not their own. Their big stories still compete for the top stories; the 2 reserved Local WA top-story slots are unchanged. **AI cost:** the other states' blocks add no writing: their multi-outlet stories were already written, and their single-outlet stories show as headline links (only Local WA's slots count as front-page slots for single-outlet and paid writing, in `edition.ts`).
5. **Worth a look**: 6 less prominent stories taken in turn from Science, Feel Good, Tech, Business and Entertainment, one per outlet, no gossip, opinion, court/crime or violent stories. Product round-ups ("6 Best Touchscreen Gloves (2026)") are kept out of here, the top stories and "And finally", but stay in their section's list (`isBuyersGuide` in `src/lib/stories.ts`).
6. The remaining section blocks. Every section list keeps at most 2 gossip stories.

Each section block shows 6 written stories (`SECTION_WRITTEN`), then 3 "More … headlines" links (`SECTION_LINKS`). `edition.ts` asks for summaries of the top stories plus each section's first 6 writable stories. A story with only one AI-usable report (covered by one outlet, or the others are headline-only such as Nine and the Guardian) is written from that report if its description is at least 120 characters, but only to fill a front-page slot. A single-outlet story it is marked "Only <outlet> so far", gets its own story page, and is rewritten as a comparison once a second owner group covers it. Court and crime stories are written in "careful" mode (`legalMode` in `src/ai/legal-risk.ts`): extra prompt rules, and `validate.ts` rejects any sentence that says someone did something criminal without saying who says so (police, court, outlet), or that labels anyone a murderer, killer, etc.; the story page adds a presumption-of-innocence note. Never written (headlines and coverage only, still shown as cards): sexual offences, young people in crime stories, suicide/self-harm, suppression orders. A failed summary is retried after 3 hours, up to 3 times; a failed rewrite keeps the existing summary.

The last top story is "And finally" (`andFinally` in `stories.ts`): the best recent Feel Good story we can write, else a science story, else a plainly uplifting Local WA/Australia/entertainment one; no hard news, crime, gossip or opinion. If a section still has fewer than 6 written stories after the 2-per-outlet limit, it is topped up from the same outlets. Written stories are kept 3 days, so section pages also show earlier write-ups at no extra cost.

### Check how stories are being grouped

```
cd "D:\Cursor Projects\SMP_News\app"
npm run snapshot
npm run cluster-report -- .cache/snapshots/<file>.json.gz 0.32
```

Lists every story covered by two or more owners, with the headlines grouped into it. The second number is the similarity threshold (higher = stricter grouping); the live value is `DEFAULT_CLUSTER_OPTIONS` in `src/lib/cluster.ts`.

**Measure grouping and sections (`npm run cluster-eval`):** on the newest snapshot (or one given), a free Gemini model reads headlines only and judges the 150 most prominent multi-outlet stories:
- **Purity:** stories whose headlines are all about one event, and the share of headlines that are strays.
- **Splits:** of the 150 most similar pairs of stories, how many are the same event.
- **Sections:** stories in a right section; the model gives a best section and an "also reasonable" one.

Load the free key first, as for the other local tests. Answers are cached in `.cache/cluster-labels.json`, so a run after a change only asks about groups that changed and is judged the same way. The first run takes about 9 minutes and about 25 free requests. The model is a noisy judge: treat 1 to 2 points as noise.

**Names and countries keep different events apart (11 Nov 2026, step 0.9):** a report doesn't join a story when its headline names different people, companies or places from the story's headlines, or a different country, and shares none of either. Examples: four companies' "appoints new managing director", the Westpac and Apple outages, and bomb threats at Italian and UK schools.
- Names are capitalised words that outlets write capitalised mid-sentence (`namesIn`). Job titles, institutions and holidays don't count (`NOT_NAMES`), and names sharing their first six letters match ("Bulgarian" and "Bulgaria").
- Countries include their people, capitals and leaders (`COUNTRIES`).
- Measured on the 11 Nov evening snapshot:
  - stories with no stray headline 76.7% → 79.3%;
  - stray headlines 10.3% → 7.2%;
  - similar pairs that are one event 28 → 33 (mostly a single analysis piece left as its own story);
  - multi-outlet stories 268 → 259: about 9 wrong groupings undone, 2 real stories lost (Canterbury and Timaru police; Santa Barbara and California).
- A lower threshold for reports sharing two names (`namedThreshold`) was tried and is off: it chained nine different Hong Kong stories.

**Suburbs and towns name their state (21 Nov 2026):** a stabbing "at Cannington shopping centre" had joined the Sydney shopping-centre stabbing. `src/lib/localities.ts` lists about 12,500 Australian suburbs and towns, each with its state, and a headline naming one counts as naming that state, so it stays apart from a story in another state (`regionsIn` in `src/lib/cluster.ts`).
- The list comes from the ABS Suburbs and Localities 2021 (Australian Bureau of Statistics, CC BY 4.0). Names that could mislead are left out: places another state shares at a similar size, English words ("Bluff"), and big overseas cities ("Dublin"). Names made only of everyday words ("Mill Park") count only in headlines that aren't in Title Case.
- **Cities and people's names (22 Nov 2026).** "Man charged over woman's death in Logan" had no state, so no police car and no Local QLD. GeoNames' Australian cities (CC BY 4.0) are added, so cities the ABS lists only as suburbs ("Logan Central") are known; a city outweighs a hamlet of the same name elsewhere (Logan City, not Logan in Victoria). A town that is also a person's name ("Logan", "Mackay", "Kelly") counts only right after "in", "at", "near" or "from" and not before another capitalised word ("Logan Paul"). It is dropped when an overseas country or state has the name ("Denmark", "Montana"), an overseas county unless the Australian place is a city of 100,000 or more ("Hampshire" out, "Logan" in), or an overseas city at least as big. Canberra is never a state's town: federal stories name it.
- **Sections use towns too, carefully.** A suburb or town right after "in", "at", "near" or "from" counts toward its state's local section (`townStatesIn`); elsewhere in a headline a town name is too often something else ("Beverly Hills penthouse", "View from The Hill"). On the 22 Nov edition this moved three stories, all rightly: Logan to Local QLD, Dianella and Cannington to Local WA.
- **Justice pool.** A crime story with no state, place or court still gets a photo: the scales of justice (pool "Justice", last on a crime story's ladder). Its photos were trimmed by hand to images of no particular place.
- **Country pools, a last resort (owner, 22 Nov 2026).** A story whose ladder is otherwise empty and whose headlines name exactly one foreign country (`countriesIn`) shows that country (`ABROAD`, `abroadOf` in `ladder.ts`): a landscape, or a big city's skyline where Commons has more of those (London, Paris, Berlin, Moscow, Beijing, Mumbai, Tehran). Gaza has its own pool, trimmed by hand to five neutral street and city views: the Gaza Strip category also holds Israel Defense Forces releases (rocket launchers, tunnels, bulldozers), which would take a side. Japan's landfill sites and a few odd US and Russian photos were removed too. On the 22 Nov edition five front-page stories gained a pool: Gaza, Dua Lipa's London home, and three US stories. Add a country by adding it to `COUNTRIES` in `cluster.ts` and `ABROAD`, then `npm run build-pools -- <subject>` and check the gallery.
- **Country pools at the end of every story abroad (22 Nov 2026).** Two of the biggest front-page stories had no photo. The capture of a Mexican cartel boss (21 reports) found no free photo in the live Mexico search, and the Justice pool's 4 photos were taken by other crime stories. Iran's attack on US bases in Bahrain had live Bahrain and United States searches that came back empty, so it never reached a country pool. A story abroad now ends its ladder with every country it names, the most named first (`abroadAll`), still after all its other pools. Mexico was added (Mexico City skylines; "New Mexico" is not Mexico), with no grouping change on two editions. On the 22 Nov edition 205 stories gained a last-resort country pool; no pool before it moved, and the Mexican Army story lost the Australian navy (Defence), as it is now abroad. The Justice pool takes Commons' Courtrooms too (8 photos, was 4). Every pool photo must now look less like "a postage stamp", "a book cover" or "an engraving or painting" than its subject: the Justice pool took two Russian and Kazakh stamps and an engraving. A book cover and a Ψ-and-scales symbol still passed and were removed by hand, along with a grainy black-and-white Mexico City shot.
- **More than one stethoscope (22 Nov 2026).** A file is shown once per edition, and quiet deaths with no stated cause all took one stethoscope photo. When Fred Nile's and Peter Fluck's deaths fell on the same picture machine, Peter Fluck had no photo. Each cause in `MEDICAL` (`death.ts`) now lists files, tried in each story's own fixed order (`storyOrder`, so picks stay stable). The stethoscope has four, all checked by eye (no people). Add files to the other causes the same way when two such deaths run at once.
- **"Airlifted to hospital" is not Health (22 Nov 2026).** "Hospital" after taken, rushed, airlifted, flown, transported, conveyed or raced "to" is part of an accident: a house collapse in Ruatoria showed a hospital. One story changed on the 22 Nov edition.
- **A heatwave is not a storm (22 Nov 2026).** Heat words (heatwave, extreme heat, scorching, swelter, hottest day, record temperatures) were in the Storm topic, so heatwave stories showed storm clouds. They are now a Heat topic with a crowded-beach pool (Commons "Crowded beaches", 36 photos). "Street thermometers" was tried and dropped: many show cold readings, which CLIP cannot read. "Heat haze" was dropped too: it gave two photos, one a bonfire that would suggest a bushfire. Two stories changed on each of three editions, all heat stories.
- **Topic words in another sense (22 Nov 2026).** A topic word must mean the topic: "passengers" alone is not Air travel (a boat capsize), a "recall" is Cars only for cars or vehicles (not coloured sand or "Seth Rogen recalls"), a "port" is Shipping only as a port of trade (not "letterbox port poisoning"), "shares" is the Share market only with a market verb ("BHP shares jump", "Asia shares head for…", not "Princess shares her story" or "the lion's share"), and "lion's share" is not Wildlife. "Premier League" is not a premier. The Defence pool (Royal Australian Navy ships) and Australia's parliaments are not offered for a story abroad (naming another country and not Australia, with no word of Australian politics such as "PM" or "Albanese"). Another country's PM ("British PM Burnham", "Spain PM Sanchez") is not Australian politics (`australianPolitics`); measured on 22 Nov, three stories lost Canberra and nothing else changed. Where the event is comes first among places: "attack on Zelensky's hometown in central Ukraine" shows Ukraine before Russia (`locatedIn`). A held related photo whose pool the story no longer reaches is dropped, so a rule change reaches stories already showing a photo. Measured on all 1,749 stories of the 22 Nov edition before going live.
- **World news from Australian feeds (22 Nov 2026).** PerthNow and The West label their `/news/conflict/` reports "Australia" too. A report whose label is Australia but which names another country and no Australian place counts as World (`abroad` in `stories.ts`). A World story becomes Australia when a third of its headlines name Australia, or half of its descriptions do; before, one description in three was enough ("citizens of Australia, Britain and Poland" filed a Gaza strike under Australia). Gaza, the West Bank, Palestinians and Hamas share Israel's key in `countriesIn`, so a report naming only Gaza is never kept apart from one naming Israel. On the 22 Nov edition seven stories moved from Australia to World, all rightly (Gaza, Iran ×2, Iraq, Prince Harry, Depardieu, US Thanksgiving advice), and grouping did not change.
- **Other words that looked local (22 Nov 2026).** "Victorian" before a building word (home, house, terrace, mansion, villa, property, style) is the style, not the state: Dua Lipa's Victorian home in Hampstead was Local VIC. Another state's local label (the ABC's Canberra feed) no longer holds when the report names a country other than Australia and none of the state's places ("coloured sand … recalled in New Zealand"). Web addresses under `/football/` and `/soccer/` are Sport, so "Newcastle draws with Arsenal" is not Local NSW. On the 22 Nov edition seven stories moved, all rightly: five football reports to Sport, Dua Lipa to World, the sand recall to Business.
- **The ABC's every-section feed (22 Nov 2026).** The ABC files many features under Australia, World, Politics, Business and Sport at once. Those labels say nothing, but the rule that makes a company story Business when Business ties with World or Australia counted them, so a former Wallaby's motor neurone disease, a cult leader and buffel grass were Business. That rule now needs informative labels (two or fewer). When Australia and World tie and every report names only another country, the story is World (Japanese MPs probing UFOs, Prince Harry's children). Measured on two editions: 16 stories moved, none wrongly.
- Remake it when the ABS releases new localities (next with the 2026 Census): the downloads and command are at the top of `src/tools/make-localities.ts`.
- Measured on the 21 Nov edition: only that story changed (Cannington left; two halves of the Sydney story joined). `cluster-eval` was unchanged.

**Story IDs stay the same (11 Nov 2026):** a story's ID (and web address, summary and photo) used to come from its earliest report, so it changed when that report left the feeds; about ten written stories an hour were being written again. Now each edition matches its stories to the earlier ones by the reports they share, and a matched story keeps its ID (`src/lib/identity.ts`, state in `.cache/stories.json`, kept 4 days). When stories merge, the one sharing most reports keeps its ID; when one splits, the part with most of the old reports keeps it. On two snapshots 14 hours apart, 104 of 146 multi-outlet stories kept their ID (74 before); the rest were new.

**One shared word is not a story (22 Nov 2026):** a report joins a story only when they share at least two words (headline and description, after dropping common words), whatever the similarity score. A short headline made one word enough: "Black Friday Gift Guide" took in "Your five-minute guide to … the 2026 WA Day Festival", which then filed the gift guides under Local WA. On the 22 Nov edition this split 28 groups. Nearly all were joined by one word ("takeaways" from the AFL Draft and from Trump's news conference, "Alta" rock carvings and the Keurig Alta, "Mint", "Yalta", "quest", "controls"). One real story lost two reports: NPR's and Pearls and Irritations' reports of the Trump–Xi–Putin meeting then fell just under the bar (0.30 against 0.32) against the Hill's reports, which now gathered around a National Review opinion piece. The labelled check (`npm run cluster-eval`) moved within its noise (purity 78.0% to 77.3% on a different top 150, three old strays gone).

**Different places stay apart (11 Nov 2026):** a headline that names an Australian state or a New Zealand region (by name or main towns) doesn't join a story whose headlines only name other ones, so "Thunderstorms forecast for Otago" and "thunderstorms over Brisbane" are two stories (`REGIONS` in `src/lib/cluster.ts`). Headlines that name no place, or one of the same places, group as before. On two saved snapshots this split none of the existing multi-outlet stories. Ambiguous names (Victoria, Canterbury, Hamilton, Nelson, Newcastle) and Canberra are left out on purpose.

### Weather and daily quiz

- **Weather** (`src/lib/weather.ts`, page `/weather/`, strip at the top of the front page): 7-day forecasts for the 8 capitals from [Open-Meteo](https://open-meteo.com/), one request per edition, free for non-commercial sites (no ads, no subscriptions), data CC BY 4.0 with the credit shown. The Bureau of Meteorology's website forecasts can't be republished or scraped (personal use only, bom.gov.au/other/copyright.shtml), and Open-Meteo no longer serves the Bureau's ACCESS model, so this is Open-Meteo's best blend. If the site ever carries ads or subscriptions, Open-Meteo needs a paid plan. The strip shows the reader's capital from their browser time zone or their choice (kept in their browser only); without scripts, Perth. If Open-Meteo is down, the strip is left out and the page says so.
- **Daily quiz** (`src/lib/quiz.ts`, page `/quiz/`, box beside the Wikipedia facts): 10 multiple-choice questions from the [Open Trivia Database](https://opentdb.com/) (CC BY-SA 4.0), chosen once per Perth day, easiest first, at most 2 per category and 3 hard ones. Niche, American-only and divisive categories and wording are filtered out (`LEFT_OUT`, `US_ONLY`, `UNSUITABLE`). Today's quiz and every question used before are kept in `.cache/quiz.json` (GitHub's Actions cache), so questions don't repeat. Readers' answers stay in their browser.

### AI summaries: switch on or off

Summaries are written during the hourly edition when the repository variable `SUMMARIES` is `on` (smp-news → Settings → Secrets and variables → Actions → Variables). Delete the variable, or set it to anything else, to switch them off; the next edition shows headlines only and the banner and About page change wording to match. Code: `src/ai/summarise.ts`.

- **Which model:** for front-page stories, the free Flash models first (about 20 free requests a day each), then free Flash-Lite (about 500 a day each). Every answer goes through the support check (`src/ai/validate.ts`); a failed answer gets one retry with the reasons, then the next model tries. Busy models are skipped for a minute.
  Other stories use Flash-Lite first, then any Flash allowance that is left. Gemma 4 (free, with a larger allowance) was tested on 11 Nov 2026 and is not usable for this: on full summary prompts it timed out after 2 minutes or returned server errors.
- **Paid key (owner, 11 Nov 2026):** only for a **front-page story with no summary yet**, after every free model failed or ran out. Everything else waits for the free allowance, which resets at 4 or 5 pm Perth: new stories elsewhere on the site show headlines only until then, and rewrites of stories that already have a summary (new outlets joined, headline naming) keep the old one. Waiting stories are listed in `pending` in `.cache/summaries.json` with the time they started waiting; the edition log and the update email show how many and the longest wait.
- **Only what is still news is written (owner, 11 Nov 2026):** off the front page, a story is written or rewritten only while a major outlet's homepage carries it now (`front`), or a report came in within the last 6 hours (`CURRENT_HOURS` in `summarise.ts`). After a stretch with no updates or no free allowance, older stories that built up fall away quietly (headlines only) instead of being caught up on; a summary a story already has stays. The queue runs front page first, then by what the major outlets are leading with (`lead`).
- **Stories stay written:** a summary is kept while its story is on the site, and for 3 days after it was last shown. It is only rewritten when the story develops (3 or more new owner groups, at most every 6 hours), when a one-outlet story gains a second, or when a rule bump says so (`LEGAL_RULES`, `FORMAT`, `NAMING`, `CHECKS`). It is never rewritten once fewer than half of the reports it was written from are still in the story (`REWRITE_KEPT_SHARE`): the story's reports have drifted to another event, and a rewrite would change its topic, so the existing summary stays (owner, 12 Nov 2026).
- **Nothing paid is lost:** the summaries file is saved after every story, written whole or not at all (`src/lib/state-file.ts`), and the workflow saves it (with the photo and story-ID files) even when the edition fails or is stopped. The edition step stops at 24 minutes so the save steps always run. The code stops at **A$3.20 a Perth day** and **A$0.40 per edition**, using an exchange rate of 1.6 to stay on the safe side; Google's A$100 monthly cap is the backstop. Change `DAILY_PAID_LIMIT_AUD` to adjust. `SUMMARY_PAID_MODEL` (variable, optional) picks the paid model; unset or empty means `gemini-3.1-flash-lite`, and only models with a price in `PAID_PRICES` can be used. If the log shows `paid 0` all day while `waiting` climbs, the paid key is not being used: check the secret and this variable.
- **Length:** the owner wants about three paragraphs where the reports allow it. Up to 9 sentences, sized to how much the outlets' descriptions say: about one sentence per 100 characters of material, at least 4 (2 for one report). The number is a ceiling and the model is told never to pad, so a thinly covered story stays short. Changing this does not rewrite existing summaries (only the `FORMAT` bump in `summarise.ts` does that, and it costs paid credit). `summarySentences()` in `src/ai/prompt.ts`. Summaries written before 9 Nov 2026 in the old 2-to-4-sentence format are rewritten once when the story now supports a longer one.
- **Full articles** (`src/lib/article.ts`): when a story includes a source with `full_text_allowed` (and not paywalled) and the paid key has room today, up to 3 of those articles are fetched (robots.txt checked for the exact page, our `SMPNewsBot` user agent, 15-second timeout), the main paragraphs extracted (about 4,000 characters at most) and given to the **paid model only**, in place of the description. The free tier never receives full text. If that fails or the paid limit is reached, the story goes down the usual free ladder with descriptions. The text lives in memory for that one call; it is never cached, stored or published, and the note under the write-up says how many full articles were read. If a source's page layout changes and the extractor gets nothing, the story silently falls back to the description.
- **Rewrites:** a summary is rewritten when 3 or more new independent owners join the story, at most every 6 hours, and only while at least half of the reports it was written from are still in the story (`REWRITE_NEW_OWNERS`, `REWRITE_GAP_HOURS`, `REWRITE_KEPT_SHARE` in `summarise.ts`). On 12 Nov 2026 (rule then 2 owners / 3 hours) about 60 of 274 summaries written in a day were rewrites, some of which switched topic.
- **Court and crime** (`src/ai/legal-risk.ts`): crime stories are written in careful mode (allegations attributed, presumption of innocence). Sexual-offence (including sexual misconduct and harassment), youth, suicide and suppression-order stories get "brief" mode: at most 3 sentences, no relationships, schools, suburbs or suicide methods; suicide stories show Lifeline and Beyond Blue numbers.
- **Names (owner, 11 Nov 2026: vague "a British author" headlines read like clickbait):** headlines name the main person when the reports do. In careful and brief stories a person may be named only when at least two independent outlets name them (in sexual-offence stories, in their own headlines, since victims are never put in headlines). Never named: anyone the reports call a victim or complainant in a sensitive story; anyone at all in a story mentioning a suppression order, someone who "cannot be named", a children's or youth court, young offenders or suicide, or a child together with a family relationship (naming the adult would identify the child). When a child or teenager is involved otherwise (an adult accused of grooming teenagers), the name must be in at least three outlets' own headlines (`src/ai/named.ts`). The support check rejects any other name.
- **Each edition** spends at most 10 minutes on summaries (a single call gives up after 45 seconds and the next model tries); stories that don't fit wait for the next hour. The log line ends with counts, e.g. `summaries for 30/134 (new 23: free 23, paid 0; kept 7; failed checks 2; waiting 52; paid A$0.000 this run, A$0.00 today)`.
- **Failed checks:** each story whose write-up failed gets a log line `Summary failed checks for <id> "<headline>" (<mode>): <model>: <reasons>`. A failed story is retried after 3 hours, at most 3 times; bumping `CHECKS` in `summarise.ts` (after relaxing or fixing a check) gives every failed story a fresh try. Two known causes, fixed 10 Nov 2026: Flash-Lite sometimes thinks until it runs out of room (`MAX_TOKENS`, so the retry uses minimal thinking), and brief (sensitive) stories whose reports hold a single fact; one checked sentence is now enough for those.
- **Memory between runs:** `.cache/summaries.json` (summaries, today's paid spend, free models used up today), carried by GitHub's Actions cache. If it is lost, everything is rewritten over the next few hours; the per-edition limit still caps spending.
- **Preview locally without publishing:** `$env:SUMMARIES="on"; $env:EDITION_OUT=".cache/preview"; $env:SUMMARY_STATE=".cache/summaries-local.json"; npm run edition` (uses only the free key unless `GEMINI_PAID_API_KEY` is set on the PC).

### Test AI summaries on a saved snapshot (nothing is published)

Needs Ollama running locally (`ollama pull gemma4:e4b`). For Gemini, use model `gemini:gemini-3.5-flash`; the key is read from the `GEMINI_API_KEY` environment variable (set as a Windows user variable on the owner's PC; on another PC copy the key and run `$env:GEMINI_API_KEY = Get-Clipboard`, which never displays it).

```
cd "D:\Cursor Projects\SMP_News\app"
npm run ai-test -- .cache/snapshots/<file>.json.gz gemma4:e4b 12
```

Writes a readable report to `.cache/ai-test/<model>.md`: each story's AI summary with the outlets it cites, the sentences the support check dropped and why, timing, the prompt-injection result, and the stories skipped as legal-risk. `OLLAMA_CPU=1` measures CPU-only speed (closer to a GitHub runner).

### The domain (thesmpnews.com)

Registered with Cloudflare Registrar (renews **7 Nov each year**; keep auto-renew on). DNS lives in Cloudflare: the apex `A`/`AAAA` records point to GitHub Pages and `www` is a `CNAME` to `geoflashmodelling.github.io`, all **DNS only** (grey cloud). The `TXT` record `_github-pages-challenge-GeoFlashModelling` proves ownership to GitHub; don't delete it. The custom domain is set in `smp-news` → Settings → Pages, which must show **Enforce HTTPS** ticked.

### Email (admin@ and corrections@thesmpnews.com)

Cloudflare Email Routing forwards mail; there is no mailbox. `admin@thesmpnews.com` and `corrections@thesmpnews.com` both forward to the owner's personal inbox (the address is in the private notes, not here). The site's About page and every story link to `corrections@`, which is set once as `CORRECTIONS_EMAIL` in `src/site/html.ts`. The catch-all rule is off, so mail to any other address at the domain bounces.

- **Change where mail goes:** Cloudflare → `thesmpnews.com` → Email → Email Routing → Destination addresses → add the new inbox (it must click Cloudflare's verification email), then edit both routing rules to use it.
- **Add an address:** Routing rules → Create routing rule → type the name, Action "Send to an email", pick the destination.
- **DNS:** Email Routing owns the three `MX` records (`route1/2/3.mx.cloudflare.net`) and the DKIM `TXT` at `cf2024-1._domainkey`. The `TXT` SPF record is `v=spf1 include:_spf.mx.cloudflare.net include:_spf.google.com ~all` (the Google part lets Gmail send as the domain). Don't delete them; they don't affect the website.
- **Inbox:** a Gmail filter puts mail to `admin@` or `corrections@` under the label "SMP News", skips the inbox and never sends it to spam.

### Nightly report (emailed at 9:30 pm Perth time)

Every evening the owner gets "S.M.P. News nightly report, <date>: all good" (or "N things to look at"), filed under the Gmail label "SMP News". It covers the last 24 hours:
- edition runs: succeeded, failed, missing, slowest, and the slowest stage;
- the live front page: up, how fresh, repeated photos, section artwork instead of photos, top stories without a summary;
- feeds failing all day, the photo mix, summaries written and failed, and paid AI spend against the A$3.20 cap.

Visitor numbers aren't included: the site has no analytics by design.

**After every hourly update** the owner also gets "S.M.P. News update <time>: OK" (or "FAILED" / "N to look at"), with that run's feeds, summaries, photos and timings, and an "AI costs" section: paid spend today against the cap and when the free allowance first ran short, month to date with a projection, summaries written free vs paid, and free requests per model since Google's daily reset (about 4 pm Perth) with when each model's free share ran out. It is the `Email this update` step at the end of `edition.yml` (`REPORT_KIND=edition`); a failure to send never fails the edition. Each edition records its requests per model (`ai` in `.cache/history.json`, counted in `src/ai/gemini.ts`). Today's paid figure is the larger of those records and the summaries' own running total for the day, because two overlapping runs can lose each other's history record.
- **How it works:** the Worker's second cron (`30 13 * * *` UTC) starts `.github/workflows/report.yml`. That runs `scripts/report.ts`, which reads each edition's numbers (`.cache/history.json`, written by `src/lib/history.ts`), GitHub's run list and the live site, and posts the text to the Worker's `https://smp-news-scheduler.smp1984-622.workers.dev/report` (repository variable `REPORT_URL`, secret `REPORT_TOKEN`). The Worker emails it through Email Routing from `reports@thesmpnews.com`, addressed to `admin@` so the Gmail filter catches it, delivered to the Worker secret `REPORT_TO` (a verified destination address).
- **Send one now:** Actions → Nightly report → Run workflow. Preview without sending: `$env:GITHUB_TOKEN = (gh auth token); $env:REPORT_DRY_RUN = "1"; npx tsx scripts/report.ts`.
- **Change the recipient:** add it as a verified destination in Email Routing, then `"new@address" | npx wrangler secret put REPORT_TO` from `scheduler/`.
- **Change what counts as a problem:** the `attention.push(...)` lines in `scripts/report.ts`.
- **If it stops arriving:** check Actions → Nightly report (a red run's log says why), then the Worker's logs in Cloudflare. If the report token ever leaks, make a new one and set it in both places (`npx wrangler secret put REPORT_TOKEN` and `gh secret set REPORT_TOKEN`).
- **Replying as admin@:** Gmail → Settings → Accounts → "Send mail as" has "S.M.P. News <admin@thesmpnews.com>", sent through `smtp.gmail.com` port 587 (TLS) with a Google app password, and "Reply from the same address the message was sent to" is on. If replies stop sending, the app password was probably revoked: make a new one at myaccount.google.com/apppasswords and paste it via "edit info" next to the address.

### Check which news feeds are working

```
cd "D:\Cursor Projects\SMP_News\app"
npm run check-feeds
```

Prints a table: ✅ / ❌ per feed, HTTP status, item count, age of the newest item and the problem if any. A feed whose newest item is over 48 hours old is flagged **stale** (a feed can keep answering long after the outlet stops updating it). Full results are saved to `.cache/feed-check.json`.

On GitHub: Actions tab → **Feed check** → **Run workflow**. It also runs every Monday morning (Perth time). The results appear on the run's summary page.

### Check publishers' terms (robots.txt)

```
npm run check-terms
```

Reads every enabled outlet's `robots.txt` and sorts it into one of three groups:

| Verdict | Meaning | What `sources.json` must say |
|---|---|---|
| ❌ exclude | robots.txt disallows our feed, or the publisher bans automated collection without written permission | `"enabled": false` |
| 🟡 headline only, no AI | Reading the feed is fine, but the publisher bans AI / machine-learning use of its content | `"ai_input_allowed": false` (headline + link only; never sent to an AI model) |
| ✅ AI input OK | No such statement (blocking AI *training* crawlers alone doesn't count) | `"ai_input_allowed": true` |

If `sources.json` disagrees with what a publisher now says, the command lists the sources to change and exits with an error. Results are saved to `config/terms-review.json`. Rerun it before adding a source and whenever the Feed check workflow reports a problem.

### Add, fix or disable a source

All sources live in `config/sources.json`. Each source has:

| Field | Meaning |
|---|---|
| `id` | Short lowercase name, e.g. `perthnow` |
| `lean` | `left`, `centre-left`, `centre`, `centre-right` or `right`, or `null` (see below). The coverage bar folds this to left / centre / right (centre-left with the left, centre-right with the right). No finer steps: MBFC's "extreme" still sits at `right` (Caldron Pool) and "least biased" is `centre`. Feel Good stories show no bar |
| `content_type` | `news`, `analysis`, `opinion` (not counted towards agreement), `feel-good`, `community` (local/suburban/student papers, community radio: unrated, shown as "local / unrated" in the bar) or `official` (government, police, universities: lean must be `null`, never in the bar, labelled "Official statement") |
| `owner_group` | Parent company, e.g. `News Corp`. Outlets with the same owner count once for independence |
| `paywall` | `free`, `partial` or `paywalled` |
| `region_of_rating` | Where the lean rating comes from: `AU`, `US` or `UK` |
| `enabled` | `false` switches the source off without deleting it |
| `full_text_allowed` | Whether the full article may be fetched and used as research for our own summaries (see "Full articles" above). `true` only where the outlet's licence or terms allow it (10 sources as of 10 Nov 2026; 360info and Global Voices added that day under CC BY. Checked and not added: ProPublica, which forbids automatic use; Mongabay, licensed per article only; and Treasury ministers, which is CC BY but has no current feed); everything else uses only the feed's title and description |
| `terms_url`, `full_text_basis` | Required when `full_text_allowed` is `true`: the terms or licence page, and the reason in a few words (e.g. "Creative Commons Attribution 4.0"). Re-check these yearly; outlets change their terms |
| `ai_input_allowed` | Whether the feed's title/description may go to an AI model. Set by `npm run check-terms` |
| `feeds` | One or more `{ url, sections, via }`. `via` is always `direct` (the outlet's own feed). Google News feeds are not allowed: their terms limit them to personal feed readers |

To **disable** a source: set `"enabled": false` and add a `notes` line saying why.
To **fix a broken feed**: find the outlet's new feed address, replace `url`, then run `npm run check-feeds`.
To **add a source**: copy an existing entry, change every field, then run `npm run validate-config`, `npm run check-terms` and `npm run check-feeds`.

`lean` may be `null` for `community` and `official` sources, or for sources that publish only in sport, science-tech, tech, entertainment or feel-good; those sources don't appear in the left / centre / right part of the bar. If a lean isn't from AllSides or Media Bias/Fact Check, say so in `notes` ("Lean is editorial judgement").

`factual` (required for every enabled source with a lean) is Media Bias/Fact Check's factual-reporting rating: `very-high`, `high`, `mostly-factual`, `mixed`, `low`, `very-low`, or `not-rated` when MBFC has no page. `factual_url` is the MBFC page. **One rule for every source, left and right (step 0.11, owner decision):** `mixed` or lower shows "Mixed factual reporting (Media Bias/Fact Check)" beside the source on story pages, linking to the page (`reliabilityNote` in `src/config/sources.ts`); there is no hand-written note any more. An edition MBFC doesn't rate (Epoch Times Australia, Spectator Australia, Guardian Australia, the Lowy Interpreter) takes its parent's rating. Ratings checked 12 Nov 2026 (`.cache/investigate/mbfc.ts` reads a page's "Factual Reporting" line; newer MBFC pages end in `-bias` or `-bias-and-credibility`). Notes then: Low: Fox News. Mixed: Breitbart, Caldron Pool, The Daily Wire, The Free Press, GB News, The Independent, The Post Millennial, Quadrant, South China Morning Post, Times of India. MBFC raised The Epoch Times to Mostly Factual (Oct 2025), so it no longer has a note. Re-check every 6 months, and when adding a source.

Valid sections: `local-wa`, `local-nsw`, `local-vic`, `local-qld`, `local-sa`, `local-tas`, `local-act`, `local-nt`, `australia`, `new-zealand`, `world`, `politics`, `business`, `sport`, `science-tech` (shown as "Science & Space"), `tech` (shown as "AI, Tech & Gadgets"), `entertainment`, `feel-good`. CI rejects any push where `sources.json` is invalid.

Headlines that are plainly shopping posts (for example "save $80", "40% off", "lowest price", "promo code", gift guides, Black Friday deals), puzzles (crossword, sudoku, Wordle) and sponsored content (links under `/sponsored/`, `/sponsored-content/`, `/partner-content/` or `/advertorial/`) are dropped automatically; the patterns are in `src/lib/blocklist.ts`.

## Owner's calendar

| When | What | Where |
|---|---|---|
| Weekly (5 min) | Open the site: is "Updated" within the last hour or two? Glance at a few stories and pictures. Check the Actions tab for red crosses | thesmpnews.com, GitHub |
| When an email arrives | GitHub failed-run emails, Google budget alerts, Dependabot pull requests (merge if CI is green) | Email |
| Within 48 hours of a reader email | Reply to anything sent to `corrections@` (the About page promises 48 hours); fix it with the recipes above | Owner's inbox |
| Monthly | Google spend (once summaries use the paid key) | AI Studio → Spend |
| By **6 Nov 2027** | Renew `STATE_REPO_TOKEN` and the scheduler's `GH_TOKEN` (steps above) | GitHub, Cloudflare |
| **7 Nov each year** | Domain renews automatically; keep a valid card on Cloudflare | Cloudflare → Domains |
| Yearly | Re-check `full_text_allowed` sources' terms; run `npm run check-terms` and `npm run check-feeds` | This repo |

**If the site stops updating:** Actions tab → Edition → the latest run's log shows why. Common causes: a feed change (`npm run check-feeds`), an expired token (Cloudflare Worker logs show 401), or GitHub having an outage (wait). Actions → Edition → **Run workflow** rebuilds by hand.

*Still to come as the pipeline is built:* pausing and resuming the site, re-running a failed edition, switching AI provider, taking down a story, rotating keys, rolling back, reading a failed Actions log.
