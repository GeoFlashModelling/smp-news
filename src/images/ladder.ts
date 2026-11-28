import { readFile } from "node:fs/promises";
import { USER_AGENT } from "../lib/http.js";
import { countriesIn, namesOtherCountry } from "../lib/cluster.js";
import type { Story } from "../lib/stories.js";
import type { ImageCache } from "./cache.js";
import { photoScores } from "./clip.js";
import { violentDeath } from "./death.js";
import { fileKey } from "./library.js";
import { medicalTrial, policeOf } from "./standin.js";
import { isBroad, type Entity } from "./wikidata.js";
import { findFiles, notAPhotoFile, type Photo } from "./wikimedia.js";

/**
 * Owner, 21 Nov 2026: every story gets a related photo, not necessarily one of the event. A story with no photo of
 * what it names takes a photo of its topic (an AI story a data centre, a cricket story a cricket ground), else of the
 * place it is about (Sydney, then New South Wales). Each is a pool of free photos from Wikimedia Commons categories,
 * which people sort by hand, so a pool holds what its name says; stories on the same topic or place take different
 * files. A related photo is vague on purpose: no headline-word rule, no picture model and no photo check apply.
 * CLIP only checks that it shows its topic or place and is not a portrait, a map or a page of text.
 */
export interface Pool {
  /** Shown as the photo's subject ("Cricket", "Sydney"). */
  subject: string;
  /** Commons categories, without "Category:". */
  categories: string[];
  /** What CLIP must see in the photo. */
  looks: string;
  /** What the photo must look like less than `looks`, besides a portrait, map, page of text or old photograph. */
  avoid?: string[];
  /** Only current-looking equipment (`MODERN_FROM`, `OLD_TECH_TITLE`). */
  modern?: boolean;
  /** Product photos on a plain background are fine when they clearly show the subject (`PRODUCT_MARGIN`). */
  products?: boolean;
}

interface Topic {
  subject: string;
  words: RegExp;
  categories: string[];
  looks: string;
  /** Its photos are of buildings (a hospital, a cinema): "the outside of a building" is not a wrong photo for it. */
  building?: boolean;
  /** A headline with these words uses the topic's words in another sense, so they don't count for it. */
  unless?: RegExp;
  modern?: boolean;
  products?: boolean;
  /** What its photos must look like less than `looks`, besides the usual (a mineral specimen among mines). */
  avoid?: string[];
}

/** A pool of things, not buildings: a building's outside is a wrong photo (an alumina refinery among data centres). */
const NOT_A_BUILDING = ["a photo of the outside of a building"];
/** A place's views, not an event in it (police at a rally among Timor-Leste's photos). */
const NOT_AN_EVENT = ["a crowd of people", "police officers", "people at a protest or rally"];

/** An AI story beside a Commodore expansion board, a museum's BESM-6 or a 1980s bank terminal (owner, 28 Nov 2026). */
const OLD_EQUIPMENT = "an old beige computer from the 1980s or 1990s";

function topicPool(t: Topic): Pool {
  const avoid = [...(t.building ? [] : NOT_A_BUILDING), ...(t.modern ? [OLD_EQUIPMENT] : []), ...(t.avoid ?? [])];
  return { subject: t.subject, categories: t.categories, looks: t.looks, ...(avoid.length ? { avoid } : {}), ...(t.modern ? { modern: true } : {}), ...(t.products ? { products: true } : {}) };
}

/** Sport first: "Swans prepare for AFLW final" is a football story before it is a Sydney one. */
const TOPICS: Topic[] = [
  { subject: "Australian rules football", words: /\b(AFLW?|footy|Brownlow)\b/, categories: ["Australian rules football matches", "Melbourne Cricket Ground"], looks: "a photo of an Australian rules football match" },
  { subject: "Rugby league", words: /\b(NRLW?|rugby league|State of Origin)\b/i, categories: ["Rugby league matches"], looks: "a photo of a rugby match" },
  { subject: "Rugby union", words: /\b(rugby|Wallabies|Wallaroos|All Blacks|Super Rugby)\b/i, categories: ["Rugby union matches", "Rugby union matches in Australia", "Rugby union in Australia"], looks: "a photo of a rugby match" },
  { subject: "Cricket", words: /\b(cricket(ers?)?|Ashes|Big Bash|BBL|WBBL|wickets?|Sheffield Shield|T20I?s?|ODIs?|Test (match|series|squad|side|captain|tour)|bowl(ers?|ing)|batters?|batsm[ae]n|innings|sandpaper|Baggy Green|SCG|Gabba|WACA)\b/i, categories: ["Test cricket", "Cricket matches", "Melbourne Cricket Ground", "Cricket in Australia", "Sydney Cricket Ground", "Adelaide Oval"], looks: "a photo of a cricket match" },
  { subject: "Football", words: /\b(soccer|A-League|Socceroos|Matildas|Premier League|FIFA|World Cup|Champions League)\b/i, categories: ["Association football matches"], looks: "a photo of a soccer match" },
  { subject: "Tennis", words: /\b(tennis|ATP|WTA|Wimbledon|Australian Open|US Open|Roland Garros)\b/i, categories: ["Tennis courts", "Tennis matches"], looks: "a photo of a tennis court" },
  { subject: "Golf", words: /\b(golf(er)?|PGA|LIV)\b/i, categories: ["Golf courses in Australia"], looks: "a photo of a golf course" },
  { subject: "Motor racing", words: /\b(F1|Formula (1|One)|Grand Prix|Supercars|MotoGP|Bathurst|motorsports?|motor ?racing|hill ?climb|speedway|drag racing)\b/i, categories: ["Formula One cars"], looks: "a photo of a racing car" },
  { subject: "Basketball", words: /\b(NBA|NBL|WNBA|basketball|Boomers|Opals)\b/i, categories: ["Basketball matches"], looks: "a photo of a basketball game" },
  { subject: "Netball", words: /\b(netball|Super Netball)\b/i, categories: ["Netball"], looks: "a photo of a netball game" },
  { subject: "Horse racing", words: /\b(Melbourne Cup|Cox Plate|Caulfield|Randwick|Flemington|jockeys?|racehorses?|horse racing)\b/i, categories: ["Horse racing in Australia"], looks: "a photo of a horse race" },
  { subject: "Cycling", words: /\b(cycling|cyclists?|Tour de France)\b/i, categories: ["Road bicycle racing"], looks: "a photo of a bicycle race" },
  { subject: "Swimming", words: /\b(swimm(ing|ers?))\b/i, categories: ["Swimming competitions"], looks: "a photo of a swimming race" },
  { subject: "Olympic Games", words: /\b(Olympics?|Olympians?|Paralympics?|Paralympians?|Commonwealth Games)\b/i, categories: ["Olympic stadiums"], looks: "a photo of a sports stadium" },
  { subject: "Elections", words: /\b(elections?|by-elections?|polling (booths?|places?|day|stations?)|ballots?|voters?|how-to-vote|democracy sausages?|campaign trail)\b/i, categories: ["Polling stations in Australia", "Voting in Australia", "Democracy sausages", "Australian federal election, 2022"], looks: "a photo of a ballot box or a polling place" },
  { subject: "Artificial intelligence", words: /\b(AI|A\.I\.|[Aa]rtificial [Ii]ntelligence|[Cc]hatbots?|ChatGPT|OpenAI|Anthropic|[Mm]achine learning|Nvidia|[Ss]emiconductors?|[Cc]hipmakers?|[Dd]ata cent(re|er)s?)\b/, categories: ["Data centers", "Server rooms", "Supercomputers", "Integrated circuits", "Printed circuit boards", "Microprocessors", "Servers (computers)"], looks: "a photo of computer servers, a data centre or computer chips", modern: true },
  { subject: "Technology", words: /\b(tech|technology|software|smartphones?|iPhone|Apple|Google|Microsoft|Meta|cyber ?(attack|security)|hackers?|hacked|data breach(es)?)\b/i, categories: ["Laptops", "Smartphones", "Tablet computers", "Computer keyboards", "Smartwatches", "Computer programming", "Desktop computers", "Computer mice", "Computer monitors"], looks: "a photo of a laptop, a smartphone, a tablet or a computer keyboard", modern: true },
  { subject: "Video games", words: /\b(video games?|gaming|gamers?|PlayStation|Xbox|Nintendo|Grand Theft Auto|GTA)\b/i, categories: ["PlayStation 5", "Nintendo Switch 2", "DualSense", "Gamescom 2025", "People playing video games", "Nintendo Switch OLED Model", "Xbox Series X", "Xbox Series S", "PlayStation 5 Pro", "Nintendo Switch Lite", "Nintendo Switch Pro Controller", "Gaming laptops", "Gamescom 2023"], looks: "a photo of a video game console, controller or people playing video games", modern: true, products: true, avoid: ["a close-up of a computer chip"] },
  { subject: "Space", words: /\b(NASA|SpaceX|rockets?|astronauts?|space station|ISS|satellites?|spacecraft|space (agency|industry|program|mission|flight|launch|podcast)|in space|outer space)\b/i, categories: ["Rocket launches"], looks: "a photo of a rocket launch" },
  { subject: "Astronomy", words: /\b(astronom(y|ers?|ical)|telescopes?|planets?|galax(y|ies)|black holes?|comets?|asteroids?|supernovae?|observator(y|ies)|neutron stars?|star system|solar system|moons?|lunar|(?<!Bruno )Mars|Martian|eclipses?|meteors?|meteorites?)\b/i, categories: ["Observatories in Australia", "Telescopes"], looks: "a photo of an observatory or a telescope", building: true },
  // "Shares" only with a market verb: "Princess shares her story" and "the lion's share" are not the market.
  { subject: "Share market", words: /\b(ASX|shares (price|prices|fell|fall|falls|falling|rose|rise|rises|rising|jump(ed|s|ing)?|slump(ed|s|ing)?|surg(e|ed|es|ing)|plung(e|ed|es|ing)|soar(ed|s|ing)?|tumbl(e|ed|es|ing)|drop(ped|s|ping)?|climb(ed|s|ing)?|rall(y|ied|ies|ying)|slide|slid|sink|sank|tank(ed|s|ing)?|crash(ed|es|ing)?|slip(ped|s|ping)?|gain(ed|s|ing)?|div(e|ed|es|ing)|rebound(ed|s|ing)?|head(ed|s|ing)?|end(ed|s)?|clos(e|ed|es)|open(ed|s)?|hit|edg(e|ed|es)|in)|share (price|prices|market|sale|buyback|trading)|stocks?|sharemarket|share market|Wall Street|S&P|Dow|Nasdaq|investors?|IPO|initial public offering|listing)\b/i, categories: ["Stock exchanges", "New York Stock Exchange", "Australian Securities Exchange"], looks: "a photo of a stock exchange", building: true },
  { subject: "Cryptocurrency", words: /\b(bitcoin|crypto(currency|currencies)?|blockchain)\b/i, categories: ["Bitcoin"], looks: "a photo of bitcoin coins" },
  { subject: "Economy", words: /\b(interest rates?|Reserve Bank|RBA|inflation|economy|economic|recession|GDP|cost of living|financial (squeeze|stress|hardship)|Treasurer|tax(es)?|budget|banks?)\b/i, categories: ["Money", "Australian dollar", "Banknotes of Australia", "Coins of Australia", "Reserve Bank of Australia", "Wallets", "Credit cards", "Bank branches in Australia"], looks: "a photo of money, a wallet, a bank card or a bank" },
  { subject: "Housing", words: /\b(housing|house prices?|property|rents?|renters|rental|mortgages?|home ?owners?|real estate|homelessness|homes)\b/i, categories: ["Houses in Australia"], looks: "a photo of houses", building: true },
  { subject: "Retail", words: /\b(retail(ers?)?|shoppers?|shopping|supermarkets?|Coles|Woolworths|Aldi|grocer(y|ies)|consumers?)\b/i, categories: ["Supermarket shelves", "Supermarkets in Australia"], looks: "a photo of a supermarket", building: true },
  // Not "gold", "copper", "uranium" or "resources" alone: "gold medal", a "copper" (police officer), Iran's uranium,
  // "human resources". Not "Vale" (the miner): it opens obituary headlines.
  { subject: "Mining", words: /\b(mining|miners?|mines?|iron ore|lithium|coal|BHP|Rio Tinto|Fortescue|critical minerals|minerals|rare earths?|nickel|bauxite|alumina|zinc|cobalt|graphite|manganese|vanadium|tungsten|(gold|copper|uranium) (mines?|miners?|projects?|producers?|output|deposits?|discover(y|ies)|explorers?|price|prices|takeover|exports?|demand|supply)|(mineral|ore) (resources?|reserves?|deposits?)|resource (estimate|upgrade|update)|MRE|(mineral|minerals|lithium|junior|resources) explorers?|smelters?|tailings|drill(ing)? results|resources (sector|industry|giant|boom|company|companies|stocks)|Codelco|Glencore|Newmont|Barrick|Anglo American|Northern Star|South32|Lynas|Iluka|IGO|Pilbara Minerals|Mineral Resources|Evolution Mining|Trafigura)\b/i, categories: ["Mining in Western Australia", "Gold mines in Western Australia", "Iron ore mines in Western Australia", "Mining in Australia", "Mines in Australia"], looks: "a photo of a mine or mining equipment", avoid: ["a close-up of a rock or mineral specimen", "a soil profile"] },
  { subject: "Energy", words: /\b(energy|electricity|power (prices|bills?|grid|stations?|network)|renewables?|solar|wind farms?|batter(y|ies)|hydrogen|transmission lines?|blackouts?|nuclear (power|energy|plants?|reactors?))\b/i, categories: ["Electricity pylons", "Wind farms in Australia", "Solar panels"], looks: "a photo of power lines, wind turbines or solar panels" },
  { subject: "Oil and gas", words: /\b(oil|petrol|fuel|OPEC|crude|LNG|gas (prices|supply|field|fields|project|projects|exporters?|reserves?|reservation|pipelines?|hub)|Brent|WTI|barrels?|refiner(y|ies)|petroleum|oilfields?|Aramco|Woodside|Santos|Chevron|ExxonMobil|Hormuz)\b/i, categories: ["Oil platforms", "LNG carriers", "Oil refineries"], looks: "a photo of an oil refinery, an oil platform or a gas tanker ship" },
  { subject: "Farming", words: /\b(farm(s|ers?|ing)?|agricultur(e|al)|ag|crops?|harvest|livestock|cattle|sheep|wheat|grain|dairy|graziers?|biosecurity)\b/i, categories: ["Agriculture in Australia", "Farms in Australia", "Wheat fields", "Cattle in Australia", "Sheep in Australia", "Tractors in Australia", "Combine harvesters"], looks: "a photo of farmland, crops or livestock" },
  { subject: "Climate", words: /\b(climate|emissions|carbon|net zero|global warming|COP\d*)\b/i, categories: ["Photovoltaic power stations", "Wind turbines in Australia", "Wind farms in Australia"], looks: "a photo of solar panels or wind turbines" },
  { subject: "Earthquake", words: /\b(earthquakes?|quakes?|tremors?|seismic|aftershocks?|tsunamis?)\b/i, categories: ["Seismometers", "Seismographs"], looks: "a photo of a seismometer or a seismograph" },
  { subject: "Bushfire", words: /\b(bush ?fires?|wildfires?|grass fires?|fire danger|fire ban|blazes?|firefighters?|backburning)\b/i, categories: ["2019–20 Australian bushfire season", "Bushfires in New South Wales", "Bushfires in Australia"], looks: "a photo of a bushfire",
    // "Three killed in blaze at Indonesian candy factory": a fire in a building is not a bushfire.
    unless: /\b(factor(y|ies)|warehouses?|apartments?|high-rise|tower block|nightclub|restaurant|hotel|shopping centre|refinery|house fire|unit fire|building fire)\b/i },
  { subject: "Flood", words: /\b(floods?|flooding|flash flood|floodwaters?)\b/i, categories: ["Floods in Australia"], looks: "a photo of a flood" },
  { subject: "Heat", words: /\b(heatwaves?|heat waves?|heat ?health|extreme heat|scorch(ing|er)|swelter(ing)?|hottest (day|night|year|month|on record)|record (heat|temperatures?))\b/i, categories: ["Crowded beaches"], looks: "a photo of a crowded beach on a hot day" },
  { subject: "Storm", words: /\b(storms?|thunderstorms?|cyclones?|hail|lightning|severe weather|weather warning|rainfall|downpour|Bureau of Meteorology|BOM)\b/i, categories: ["Thunderstorms", "Cumulonimbus clouds"], looks: "a photo of storm clouds" },
  { subject: "Drought", words: /\b(drought|dry spell|water restrictions)\b/i, categories: ["Drought"], looks: "a photo of dry land" },
  // "Airlifted to hospital" is an accident, not a health story.
  { subject: "Health", words: /\b((?<!\b(taken|rushed|airlifted|flown|transported|conveyed|raced) to )hospitals?|health|patients?|doctors?|nurses?|surgery|surgeons?|medical|medicine|disease|virus|vaccines?|cancer|GPs?|Medicare|emergency department|ambulances?|paramedics?|Ebola|births?|freebirth(s|ing)?|midwi(fe|ves)|maternity|pregnan(t|cy)|cholesterol|gene therapy|clinical trials?|human trials?)\b/i, categories: ["Hospitals", "Ambulances in Australia"], looks: "a photo of a hospital or an ambulance", building: true },
  { subject: "Science", words: /\b(scientists?|researchers?|research|study|studies|discovery|laborator(y|ies)|CSIRO|mathematic(s|ians?)|proof)\b/i, categories: ["Laboratories"], looks: "a photo of a science laboratory" },
  { subject: "Education", words: /\b(schools?|students?|teachers?|education|classrooms?|principals?|NAPLAN|universit(y|ies)|TAFE|campus|college)\b/i, categories: ["Classrooms", "Schools in Australia", "Universities"], looks: "a photo of a school or university", building: true },
  // Not "passengers" alone: boats, buses and trains carry them too.
  { subject: "Air travel", words: /\b(airlines?|flights?|airports?|Qantas|Jetstar|Virgin Australia|aviation|aircraft|planes?|(air|airline|plane) passengers?|airspace)\b/i, categories: ["Sydney Airport", "Melbourne Airport", "Qantas", "Airliners"], looks: "a photo of a passenger airliner or an airport", building: true },
  { subject: "Rail", words: /\b(railways?|rail (line|lines|network|services?|link|freight|corridor|crossing)|light rail|metro|trams?|train (line|lines|station|stations|services?|network|drivers?|passengers|crash)|derail(ed|ment)|(commuter|freight|passenger|bullet|high-speed) trains?)\b/i, categories: ["Rail transport in Australia"], looks: "a photo of a train" },
  // Not "port" alone: it is also the drink ("letterbox port poisoning").
  { subject: "Shipping", words: /\b((container|shipping|sea|cargo|busiest) ports?|ports? (of|authority|authorities|strike|workers|congestion|operators?|terminals?)|wharf|wharves|shipping|cargo|container ships?|freight|exports?|imports?|tariffs?|trade deals?)\b/i, categories: ["Container terminals", "Container ships"], looks: "a photo of a container port or ship" },
  { subject: "Roads", words: /\b(roads?|traffic|highways?|motorways?|freeways?|motorists?|tolls?|speed cameras?|boat ramp|seat ?belts?|speeding|drink[- ]driv(ing|ers?)|drug[- ]driv(ing|ers?)|demerit points?|road safety|road toll)\b/i, categories: ["Roads in Australia"], looks: "a photo of a road" },
  { subject: "Cars", words: /\b(EVs?|electric vehicles?|car ?makers?|Tesla|Toyota|BYD|Hyundai|Honda|Ford|Mazda|Kia|carmaker|new car|car review|SUV|ute|(car|vehicle|airbag) recalls?|recalls? [\d,]+ (cars|vehicles|utes|SUVs))\b/i, categories: ["Automobiles in Australia"], looks: "a photo of a car" },
  { subject: "Defence", words: /\b(defen[cs]e force|ADF|military|army|navy|air force|troops|soldiers|submarines?|AUKUS|warships?|frigates?)\b/i, categories: ["Ships of the Royal Australian Navy"], looks: "a photo of a navy ship" },
  { subject: "Film", words: /\b(films?|movies?|cinemas?|box office|Oscars?|Hollywood|actors?|actress)\b/i, categories: ["Cinemas in Australia", "Cinemas in Sydney", "Cinemas in Melbourne", "Cinemas in Brisbane", "Cinemas in Perth", "Cinema auditoriums", "Movie projectors"], looks: "a photo of a cinema or a film projector", building: true },
  { subject: "Performing arts", words: /\b(ballet|ballerinas?|dancers?|dance (company|troupe|show)|line dancing|theatre|theater|opera|musicals?|orchestras?|symphony|stage show|Broadway|West End)\b/i, categories: ["Ballet performances", "Theatres in Sydney"], looks: "a photo of a stage performance or a theatre", building: true },
  { subject: "Music", words: /\b(music|concerts?|albums?|singers?|bands?|rappers?|festival|Grammys?|ARIA)\b/i, categories: ["Concerts"], looks: "a photo of a concert stage" },
  { subject: "Television", words: /\b(TV|television|streaming|Netflix|Foxtel|Binge|reality show|sitcom|episodes?|showrunner|renewed for (a )?(second|third|fourth|fifth|new) season)\b/i, categories: ["Television cameras"], looks: "a photo of a television camera" },
  { subject: "Books and art", words: /\b(books?|novels?|authors?|writers?|publish(er|ing)|librar(y|ies)|literary|painting|artists?|gallery|auction|museum)\b/i, categories: ["Bookshelves", "Art Gallery of New South Wales", "National Gallery of Victoria", "Bookshops in Australia"], looks: "a photo of books, a bookshop or an art gallery", building: true },
  { subject: "Food", words: /\b(food|restaurants?|chefs?|cafes?|coffee|recipes?|dining|wine|beer|strawberr(y|ies))\b/i, categories: ["Fruit and vegetable markets", "Queen Victoria Market", "Cafés in Melbourne", "Food markets"], looks: "a photo of food or a food market" },
  // One pool per animal: "Whale carcass washes up at Preston Beach" took a scorpion from a pool of every animal.
  { subject: "Whales", words: /\b(whales?|whale-watching|humpbacks?|orcas?)\b/i, categories: ["Megaptera novaeangliae", "Eubalaena australis", "Whale watching in Australia"], looks: "a photo of a whale" },
  { subject: "Sharks", words: /\b(sharks?|shark-proof)\b/i, categories: ["Carcharodon carcharias", "Selachimorpha"], looks: "a photo of a shark" },
  { subject: "Koalas", words: /\b(koalas?)\b/i, categories: ["Phascolarctos cinereus"], looks: "a photo of a koala" },
  { subject: "Kangaroos", words: /\b(kangaroos?)\b/i, categories: ["Macropus giganteus", "Osphranter rufus"], looks: "a photo of a kangaroo" },
  { subject: "Crocodiles", words: /\b(crocodiles?|salties)\b/i, categories: ["Crocodylus porosus"], looks: "a photo of a crocodile" },
  { subject: "Snakes", words: /\b(snakes?|snakebites?|pythons?)\b/i, categories: ["Pseudonaja textilis", "Morelia spilota"], looks: "a photo of a snake" },
  // Lower case, or a headline's first word: "Forest & Bird" is a society and "Fish call looms for Swans" a player.
  { subject: "Birds", words: /^(Birds?|Birdlife|Cockatoos?|Parrots?|Emus?)\b|\b(birds?|birdlife|cockatoos?|parrots?|emus?)\b/, categories: ["Birds of Australia"], looks: "a photo of a bird" },
  { subject: "Fish and fishing", words: /^(Fish|Fishing|Fishers|Fisher(men|ies)|Anglers?|Barramundi|Aquaculture)\b|\b(fish|fishing|fishers|fisher(men|ies)|anglers?|[Bb]arramundi|hatcher(y|ies)|aquaculture|fish farms?)\b/, categories: ["Lates calcarifer", "Fishing in Australia", "Recreational fishing"], looks: "a photo of fish or people fishing" },
  // A story naming no animal above: Australia's best-known animals, never a different named one.
  { subject: "Wildlife", words: /\b(wildlife|species|endangered|animals?|zoo)\b/i, categories: ["Macropus giganteus", "Phascolarctos cinereus"], looks: "a photo of an Australian animal" },
  { subject: "Coast", words: /\b(beach(es)?|surf(ing|ers?)?|reef|ocean|coast(al|line)?|lifesavers?|schoolies)\b/i, categories: ["Beaches of Australia"], looks: "a photo of a beach" },
  { subject: "Tourism", words: /\b(tourism|tourists?|travel(lers?)?|holidays?|cruise)\b/i, categories: ["Tourists"], looks: "a photo of tourists" },
];

/** The sports above: their photos show the game itself, so they keep their place before a story's country. */
const SPORTS = new Set(TOPICS.slice(0, TOPICS.findIndex((t) => t.subject === "Olympic Games") + 1).map((t) => t.subject));

/** Politics: the parliament of the state the story is about, else Parliament House in Canberra. */
const POLITICS = /\b(parliament|government|ministers?|premier(?! League)|MPs?|senate|senators?|legislation|legislative|bill|elections?|polls?|polling|voters?|vote|campaign|Labor|Liberals?|Coalition|Greens|One Nation|Nationals|Teals?|opposition|Prime Minister|PM|(?<!Francesca )Albanese|cabinet)\b/i;
const FEDERAL = /\b(federal|Canberra|(?<!Francesca )Albanese|Prime Minister|PM|senate|senators?|Commonwealth)\b/i;
/** A state's politics: its parliament, never Canberra's; no parliament when the story doesn't say which state. */
const STATE_POLITICS = /\b(premiers?(?! League)|state (election|government|parliament|budget|MPs?|Labor|Liberals?))\b/i;
/** About the whole country: Australia's landscapes, not the state of the outlet that filed it. */
const NATIONAL = /\b(Australia-wide|nationwide|across (the )?(country|nation|Australia)|every state|national (rallies|protests?|strikes?|day of action))\b/i;

/**
 * Courts of the story's own state or New Zealand: a foreign courthouse (North Carolina, Panama) would put an
 * Australian story somewhere else. A story elsewhere gets no court.
 */
const COURT_WORDS = /\b(courts?|courthouses?|judges?|(?<!(clinical|human|drug|medical|vaccine|field) )trials?|inquests?|coroners?|lawsuits?|sued|suing|tribunal|jury|class action|magistrates?|convict(ed|ion)|sentenced|pleaded guilty|acquitted)\b/i;
const COURT_WORDS_NOT_TRIAL = new RegExp(COURT_WORDS.source.replace(/\|\(\?<!.*?\) \)trials\?/, ""), "i");
const COURTS: Record<string, { subject: string; categories: string[] }> = {
  WA: { subject: "Courts, Western Australia", categories: ["Court houses in Western Australia"] },
  NSW: { subject: "Courts, New South Wales", categories: ["Court houses in New South Wales"] },
  VIC: { subject: "Courts, Victoria", categories: ["Supreme Court of Victoria", "Flemington Court House", "Bairnsdale Court House", "Warrnambool Court House"] },
  QLD: { subject: "Courts, Queensland", categories: ["Court houses in Queensland"] },
  SA: { subject: "Courts, South Australia", categories: ["Court houses in South Australia"] },
  TAS: { subject: "Courts, Tasmania", categories: ["Court houses in Tasmania"] },
  NT: { subject: "Courts, Northern Territory", categories: ["Court houses in the Northern Territory", "Old Courthouse, Alice Springs"] },
  ACT: { subject: "Courts, Canberra", categories: ["High Court of Australia, Canberra building", "Court houses in the Australian Capital Territory"] },
  NZ: { subject: "Courts, New Zealand", categories: ["Courthouses in New Zealand"] },
};
const courtPool = (c: { subject: string; categories: string[] }): Pool => ({ ...c, looks: "a photo of a courthouse building" });
/** A crime story with no state, place or court (owner: never without a photo) shows no place at all. */
const JUSTICE: Pool = { subject: "Justice", categories: ["Scales of justice", "Gavels", "Courtrooms", "Witness stands", "Jury boxes"], looks: "a photo of the scales of justice, a judge's gavel or a courtroom" };
/** Words of Australian politics: a headline with them is an Australian story whatever country it names. */
const AUSTRALIAN_POLITICS = /\b(PM|(?<!Francesca )Albanese|Canberra|federal|Coalition|Labor|Liberals?|Greens|One Nation|Nationals|Teals?|Dutton|Ley)\b/;
/** "British PM Burnham" is another country's PM, so it is not a word of Australian politics. */
function australianPolitics(line: string): boolean {
  const own = line.replace(/\b(\p{Lu}[\p{L}.]+)\s+PM\b/gu, (all, word: string) => ([...countriesIn(word)].some((c) => c !== "Australia") ? word : all));
  return AUSTRALIAN_POLITICS.test(own);
}
/** Topics whose photos are Australian (the Royal Australian Navy's ships): not for a story abroad. */
const AUSTRALIAN_ONLY = new Set(["Defence"]);
/** Where the event is: "attack on Zelensky's hometown in central Ukraine" is in Ukraine, not Russia. */
const LOCATED = String.raw`\b(in|at|near|across|over|off|outside) (the )?((north|south|east|west|central|northern|southern|eastern|western|north-east(ern)?|north-west(ern)?|south-east(ern)?|south-west(ern)?|rural|regional|occupied) )?`;
export function locatedIn(line: string, name: string): boolean {
  return new RegExp(`${LOCATED}${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(line);
}
/**
 * Topics hard news never shows: a classroom, hospital or shop beside a stabbing, a school blast or a strike on a
 * clinic points at real people and real places (owner, 28 Nov 2026: a US children's hospital for medics killed in
 * Gaza, a Brazilian classroom for a school-camp abuse story).
 */
const NOT_FOR_HARD_NEWS = new Set(["Education", "Health", "Retail"]);
/** Deaths, attacks, war and abuse, besides `VIOLENT` crime words. */
const HARD_NEWS = /\b(kills?|killed|dead|deaths?|died|dies|explosions?|blasts?|air ?strikes?|strikes? (on|kills?|hits?)|bombard(ed|ment)|shelling|war|abuse[ds]?|inappropriately|molest(ed|ation)?|grooming|drown(ed|ing)?)\b/i;
/** A crime of violence shows its place, a court or its police vehicle (owner); a topic only when it has none of those. */
const VIOLENT = /\b(stab(bed|bing|bings)?|shoot(ing|ings)?(?!\s+down?\b)|shot(?!\s+down?\b)|murder(ed|s)?|manslaughter|assault(ed)?|rape[ds]?|sexual|abduct(ed|ion)?|kidnap(ped|ping)?|terror(ism|ist)?|bomb(ing|s)?|siege|carjack(ing|ed)|violen(t|ce)|attack(ed|s)?|killed|killing)\b/i;
const PARLIAMENT: Record<string, { subject: string; categories: string[] }> = {
  WA: { subject: "Parliament House, Perth", categories: ["Parliament House, Perth"] },
  NSW: { subject: "Parliament House, Sydney", categories: ["Parliament House, Sydney"] },
  VIC: { subject: "Parliament House, Melbourne", categories: ["Parliament House, Melbourne"] },
  QLD: { subject: "Parliament House, Brisbane", categories: ["Parliament House, Brisbane"] },
  SA: { subject: "Parliament House, Adelaide", categories: ["Parliament House, Adelaide"] },
  TAS: { subject: "Parliament House, Hobart", categories: ["Parliament House, Hobart"] },
  NT: { subject: "Parliament House, Darwin", categories: ["Parliament House, Darwin"] },
  ACT: { subject: "Parliament House, Canberra", categories: ["Parliament House, Canberra"] },
  NZ: { subject: "New Zealand Parliament", categories: ["New Zealand Parliament Buildings", "Parliament House, Wellington"] },
};
/** A story's own state or New Zealand, when it names no place with photos. */
const HOME: Record<string, { subject: string; categories: string[] }> = {
  WA: { subject: "Western Australia", categories: ["Landscapes of Western Australia", "Skylines of Perth", "Beaches of Western Australia"] },
  NSW: { subject: "New South Wales", categories: ["Skylines of Sydney", "Landscapes of New South Wales"] },
  VIC: { subject: "Victoria", categories: ["Skylines of Melbourne"] },
  QLD: { subject: "Queensland", categories: ["Skylines of Brisbane", "Landscapes of Queensland"] },
  SA: { subject: "South Australia", categories: ["Skylines of Adelaide", "Landscapes of South Australia"] },
  TAS: { subject: "Tasmania", categories: ["Landscapes of Tasmania"] },
  NT: { subject: "Northern Territory", categories: ["Landscapes of the Northern Territory"] },
  ACT: { subject: "Canberra", categories: ["Parliament House, Canberra"] },
  NZ: { subject: "New Zealand", categories: ["Landscapes of New Zealand", "Cityscapes of Wellington", "Skylines of Auckland", "Lake Taupō", "Queenstown, New Zealand"] },
  AU: { subject: "Australia", categories: ["Landscapes of Australia"] },
};
const homePool = (h: { subject: string; categories: string[] }): Pool => ({ ...h, looks: `a landscape photo of ${h.subject}`, avoid: NOT_AN_EVENT });

/**
 * Owner, 22 Nov 2026: a story abroad with no other pool shows its country, as a last resort. Keyed by `countriesIn`
 * in `cluster.ts`; Israel and Palestine share a key there, so the Gaza Strip has its own entry, chosen by name.
 */
const ABROAD: Record<string, { subject: string; categories: string[] }> = {
  "United States": { subject: "United States", categories: ["Landscapes of the United States"] },
  "United Kingdom": { subject: "London", categories: ["Skylines of London"] },
  Italy: { subject: "Italy", categories: ["Landscapes of Italy"] },
  France: { subject: "Paris", categories: ["Skylines of Paris"] },
  Germany: { subject: "Berlin", categories: ["Skylines of Berlin"] },
  Spain: { subject: "Spain", categories: ["Landscapes of Spain"] },
  Russia: { subject: "Moscow", categories: ["Skylines of Moscow", "Landscapes of Russia"] },
  Ukraine: { subject: "Ukraine", categories: ["Landscapes of Ukraine"] },
  China: { subject: "Beijing", categories: ["Skylines of Beijing", "Landscapes of China"] },
  Japan: { subject: "Japan", categories: ["Landscapes of Japan"] },
  India: { subject: "Mumbai", categories: ["Skylines of Mumbai"] },
  Indonesia: { subject: "Indonesia", categories: ["Landscapes of Indonesia"] },
  "Israel and Palestine": { subject: "Israel", categories: ["Landscapes of Israel"] },
  Gaza: { subject: "Gaza Strip", categories: ["Gaza Strip"] },
  Iran: { subject: "Tehran", categories: ["Skylines of Tehran", "Landscapes of Iran"] },
  Canada: { subject: "Canada", categories: ["Landscapes of Canada"] },
  Mexico: { subject: "Mexico City", categories: ["Skylines of Mexico City", "Landscapes of Mexico"] },
  Poland: { subject: "Poland", categories: ["Landscapes of Poland"] },
  Philippines: { subject: "Philippines", categories: ["Landscapes of the Philippines"] },
  "Papua New Guinea": { subject: "Port Moresby", categories: ["Port Moresby", "Landscapes of Papua New Guinea"] },
  Afghanistan: { subject: "Kabul", categories: ["Skylines of Kabul", "Views of Kabul", "Landscapes of Afghanistan"] },
};
const abroadPool = (a: { subject: string; categories: string[] }): Pool => ({ ...a, looks: `a landscape or city photo of ${a.subject}`, avoid: NOT_AN_EVENT });

/** The one foreign country the headlines name (the Gaza Strip when they name Gaza), or null for none or several. */
export function abroadOf(lines: string[]): string | null {
  const foreign = [...countriesIn(lines.join(" | "))].filter((c) => c !== "Australia" && c !== "New Zealand");
  if (foreign.length !== 1) return null;
  return foreign[0] === "Israel and Palestine" && lines.some((l) => /\bGaza\b/.test(l)) ? "Gaza" : foreign[0]!;
}
/** Every foreign country the headlines name, the most named first (the Gaza Strip for Israel when they name Gaza). */
export function abroadAll(lines: string[]): string[] {
  const count = (c: string) => lines.filter((l) => countriesIn(l).has(c)).length;
  // "US military repelled drones at UK airbase": the country after "in", "at", "near"… is where it happened.
  const after = new RegExp(`${LOCATED}((?:\\p{Lu}[\\p{L}'’.-]*\\s?){1,3})`, "giu");
  const at = (c: string) => lines.filter((l) => [...l.matchAll(after)].some((m) => countriesIn(m.at(-1)!.trim()).has(c))).length;
  // Level counts: the one named first ("Iran says it has attacked US military posts").
  const words = lines.join(" | ").split(" ");
  const first = (c: string) => words.findIndex((_, i) => countriesIn(words.slice(0, i + 1).join(" ")).has(c));
  return [...countriesIn(lines.join(" | "))]
    .filter((c) => c !== "Australia" && c !== "New Zealand")
    .sort((a, b) => at(b) - at(a) || count(b) - count(a) || first(a) - first(b))
    .map((c) => (c === "Israel and Palestine" && lines.some((l) => /\bGaza\b/.test(l)) ? "Gaza" : c));
}
const parliamentPool = (p: { subject: string; categories: string[] }): Pool => ({ ...p, looks: "a photo of a parliament building" });

/**
 * A section's own topics: tried before the story's other topics, and the first is its fallback when no headline word
 * names one (owner, 28 Nov 2026: a gaming story named only its game; a mining one "Barkly" and "MRE").
 */
const SECTION_TOPICS: Partial<Record<string, string[]>> = { mining: ["Mining", "Oil and gas"], gaming: ["Video games"] };
/** A section's photos when nothing else in the story leads anywhere; Politics uses its state's parliament or Canberra. */
const SECTION_LAST: Partial<Record<string, string[]>> = { tech: ["Technology", "Artificial intelligence"], "science-tech": ["Science"], entertainment: ["Film"] };

/** Every topic, parliament, court and home pool: built once into `POOL_FILE` by `npm run build-pools`. */
export function fixedPools(): Pool[] {
  return [
    ...TOPICS.map(topicPool),
    ...Object.values(PARLIAMENT).map(parliamentPool),
    ...Object.values(COURTS).map(courtPool),
    JUSTICE,
    ...Object.values(HOME).map(homePool),
    ...Object.values(ABROAD).map(abroadPool),
  ];
}

/** The story's own words for topic matching: its headlines and our written headline. */
function storyText(story: Story): string[] {
  return [story.writeup?.summary?.headline ?? "", ...story.items.map((i) => i.title)].filter(Boolean);
}

const wordsIn = (re: RegExp, line: string) => line.match(new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`))?.length ?? 0;

/**
 * Topics the story's headlines name, the most topic words first, then in the list's order: "SA Health worker
 * snooped on patients' records" is Health (two words) before Work (one).
 */
export function topicsOf(story: Story): Topic[] {
  const lines = storyText(story);
  return TOPICS.map((t, i) => ({ t, i, n: lines.reduce((sum, l) => sum + (t.unless?.test(l) ? 0 : wordsIn(t.words, l)), 0) }))
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n || a.i - b.i)
    .map((x) => x.t);
}

function politicsPool(story: Story, region: string | null): Pool | null {
  const lines = storyText(story);
  if (!lines.some((l) => POLITICS.test(l))) return null;
  const federal = lines.some((l) => FEDERAL.test(l));
  const state = lines.some((l) => STATE_POLITICS.test(l));
  const where = federal && !state ? "ACT" : region ?? (!state && /^(politics|australia)$/.test(story.section) ? "ACT" : null);
  const house = where ? PARLIAMENT[where] : undefined;
  return house ? parliamentPool(house) : null;
}

/**
 * A place's views: its skylines and landscapes; a town's own Commons category too (a country's holds anything). A
 * place smaller than a country is checked only as a photo of it, not as a view: RAF Lakenheath's own photos are of
 * its jets, and "a landscape or city photo" refused every one (owner, 28 Nov 2026).
 */
function placePool(e: Entity): Pool {
  const name = e.item.category ?? e.item.label;
  if (isBroad(e)) return { subject: e.item.label, categories: [`Skylines of ${name}`, `Landscapes of ${name}`, `Cityscapes of ${name}`], looks: `a landscape or city photo of ${e.item.label}`, avoid: NOT_AN_EVENT };
  return { subject: e.item.label, categories: [`Skylines of ${name}`, `Landscapes of ${name}`, name], looks: `a photo of ${e.item.label}`, avoid: NOT_AN_EVENT };
}

/**
 * The pools a story tries in order: politics, a court (its own state's, when it names one), its topics, the towns
 * and cities it names, then the states and countries it names, then its own state or New Zealand (Australia for a
 * national story); a story with none of these, its one foreign country (`ABROAD`). A crime story (owner: the place,
 * a court or the police vehicle) tries its court first and no
 * politics; a violent one no topics either (a school stabbing never shows a classroom).
 */
export function ladderPools(story: Story, entities: Entity[], crime: boolean): Pool[] {
  const lines = storyText(story);
  const where = (e: Entity) => lines.filter((l) => locatedIn(l, e.name)).length;
  const places = entities.filter((e) => e.kind === "place").sort((a, b) => where(b) - where(a) || b.mentions - a.mentions);
  const named = countriesIn(lines.join(" | "));
  // New Zealand has its own section here; "PM backs up his jab at Putin" is Albanese's story.
  const abroad = [...named].some((c) => c !== "Australia" && c !== "New Zealand") && !named.has("Australia") && !named.has("New Zealand") && !lines.some(australianPolitics);
  const region = policeOf(story);
  // Australia's parliaments are for Australian politics: Poland's defence minister is not Canberra.
  const politics = crime || abroad ? null : politicsPool(story, region);
  const courtWords = medicalTrial(story) ? COURT_WORDS_NOT_TRIAL : COURT_WORDS;
  const court = region && COURTS[region] && (crime || lines.some((l) => courtWords.test(l))) ? courtPool(COURTS[region]!) : null;
  const violent = crime && (violentDeath(story) || lines.some((l) => VIOLENT.test(l)));
  const hard = crime || violentDeath(story) || lines.some((l) => VIOLENT.test(l) || HARD_NEWS.test(l));
  const own = SECTION_TOPICS[story.section] ?? [];
  const topics = topicsOf(story)
    .filter((t) => (!hard || !NOT_FOR_HARD_NEWS.has(t.subject)) && !(abroad && AUSTRALIAN_ONLY.has(t.subject)))
    .sort((a, b) => Number(own.includes(b.subject)) - Number(own.includes(a.subject)))
    .map(topicPool);
  // Its section's photos when no headline word names them: "Stranger than Heaven" names no console.
  const sectionTopic = own.length && !topics.some((t) => own.includes(t.subject)) ? TOPICS.find((t) => t.subject === own[0]) : undefined;
  const home = lines.some((l) => NATIONAL.test(l)) && !places.length ? "AU" : region;
  const allTopics = [...(crime ? [] : topics), ...(sectionTopic && !crime ? [topicPool(sectionTopic)] : [])];
  // A match is its sport wherever it is played: a cricket ground before London's skyline.
  const sportFirst = abroad ? allTopics.filter((t) => SPORTS.has(t.subject)) : allTopics;
  const topicPools = allTopics.filter((t) => !sportFirst.includes(t));
  // Owner, 28 Nov 2026: a story abroad shows where it happened before its topic (Gaza, not a hospital; Afghanistan,
  // not a classroom), then every country it names, the one it happened in first. An Australian story keeps its topic
  // first: its housing or cricket says more than a view of Perth.
  const countries = abroad ? abroadAll(lines).filter((c) => ABROAD[c]).map((c) => abroadPool(ABROAD[c]!)) : [];
  // A parliament leads a Politics story; elsewhere its topic says more ("How much housing each state is set to build"
  // showed Parliament House's plaque, 28 Nov 2026).
  const leadPolitics = politics && (story.section === "politics" || !sportFirst.length) ? politics : null;
  const pools: Pool[] = [
    ...(leadPolitics ? [leadPolitics] : []),
    ...(court ? [court] : []),
    ...sportFirst,
    ...(politics && !leadPolitics ? [politics] : []),
    ...places.filter((e) => !isBroad(e)).map(placePool),
    ...(crime && !violent ? topics : []),
    ...places.filter((e) => isBroad(e)).map(placePool),
    ...countries,
    ...topicPools,
    ...(home && HOME[home] ? [homePool(HOME[home]!)] : []),
    // Owner: a severe crime is never without a photo. Its topic only when it has no court, place or state.
    ...(violent ? topics : []),
    ...(crime ? [JUSTICE] : []),
  ];
  // The Justice pool runs out when many crime stories abroad share it, and a live search can come back empty.
  if (!abroad && !pools.length) {
    const country = abroadOf(lines);
    if (country && ABROAD[country]) pools.push(abroadPool(ABROAD[country]!));
  }
  // Last of all, the section's own photos: "Scathing report slams toothless sanctions watchdog" names no topic or place.
  if (!crime) {
    for (const last of SECTION_LAST[story.section] ?? []) pools.push(topicPool(TOPICS.find((t) => t.subject === last)!));
    // Only a story that names Australia, a state or Canberra's politics: the section also holds magazines' essays
    // ("Tom Eliot's Schooldays") and other countries' politics. Never a premier's story that doesn't say which state.
    const australian = named.has("Australia") || region !== null || lines.some((l) => FEDERAL.test(l) || australianPolitics(l));
    const elsewhere = abroad || named.has("New Zealand") || (!named.has("Australia") && namesOtherCountry(lines.join(" | ")));
    const unknownState = !region && lines.some((l) => STATE_POLITICS.test(l));
    if (story.section === "politics" && australian && !elsewhere && !unknownState) pools.push(parliamentPool(PARLIAMENT[region && PARLIAMENT[region] ? region : "ACT"]!));
  }
  return pools.filter((p, i) => pools.findIndex((q) => q.subject === p.subject) === i);
}

const COMMONS_API = "https://commons.wikimedia.org/w/api.php";
const TIMEOUT_MS = 20_000;
const LISTED = 500;
const POOL_SIZE = 80;
/** A category with fewer photos than this is topped up from its first subcategories. */
const ENOUGH = 30;
const SUBCATEGORIES = 8;
const WIDEST = 2.4;
const NARROWEST = 1.2;
const SHOW_WIDTH = 400;
/** Older photos look dated next to today's news (a 1909 swimming race, 1950s diners), as for searches. */
const OLDEST_YEAR = 2005;
const OLD_TITLE = /\b(1[89]\d\d)s?\b|\b(StateLib\w*|State Library|SLNSW|SLV|archives?|GN\d{4,}|historical|Wellcome)\b/i;

interface Listing {
  files: string[];
  subcategories: string[];
}

/** A category's JPEG files and subcategories. Kept a week; a failure is tried next edition. */
async function listCategory(category: string, cache: ImageCache): Promise<Listing> {
  const key = `catlist1:${category}`;
  const known = cache.get<Listing>(key);
  if (known) return known;
  const params = new URLSearchParams({ action: "query", format: "json", formatversion: "2", list: "categorymembers", cmtitle: `Category:${category}`, cmtype: "file|subcat", cmlimit: String(LISTED) });
  try {
    const res = await fetch(`${COMMONS_API}?${params}`, { headers: { "user-agent": USER_AGENT }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`Commons API ${res.status}`);
    const members = ((await res.json()).query?.categorymembers ?? []) as { title: string; ns: number }[];
    const listing = {
      files: members.filter((m) => m.ns === 6 && /\.jpe?g$/i.test(m.title)).map((m) => m.title.replace(/^File:/, "")).filter((f) => !notAPhotoFile(f)),
      subcategories: members.filter((m) => m.ns === 14).map((m) => m.title.replace(/^Category:/, "")),
    };
    cache.set(key, listing);
    return listing;
  } catch (err) {
    console.log(`Commons category "${category}" not listed (${err instanceof Error ? err.message : err}).`);
    return { files: [], subcategories: [] };
  }
}

/**
 * A file named for an event: a protest, a ceremony, a vigil, flags at half-mast, a team on the steps, a burnt-out
 * building. Beside another story it says something happened that did not (22 Nov 2026: an MP's cancer leave showed
 * Parliament flying Norway's flag in solidarity; the NZ Parliament pool also held an occupation, a proclamation and
 * a protest). A poster or portrait puts a named person beside a story not about them (an Albanese poster in the
 * Elections pool). A pool whose own subject is the event keeps it.
 */
const EVENT_TITLE =
  /\b(protests?|protesters?|demonstrations?|rall(y|ies)|occupation|riots?|internet blackout|vigils?|funerals?|half[- ]mast|proclamation|ceremon(y|ies)|coronation|inaugurations?|solidarity|squad|burnt out|fire damage|war in|war work|security patrol|posters?|portraits?|victims?|massacres?|prisoners? of war|trial of)\b/i;

export function shotAtEvent(title: string, pool: Pool): boolean {
  const event = title.replace(/_/g, " ").match(EVENT_TITLE)?.[0];
  return event !== undefined && !new RegExp(`\\b${event}\\b`, "i").test(`${pool.subject} ${pool.looks}`);
}

/**
 * Not a camera photo by its name, or a named official at work, who would stand beside stories not about them (28 Nov
 * 2026: Share market held 13 photos of US Agriculture Secretary Perdue at the NYSE, Justice 10 copies of a 3D gavel,
 * Parliament House, Sydney, Secretary Pompeo). A building named for an office ("Prime Minister's Courtyard") stays.
 */
const NOT_PHOTO_TITLE = /\b(3D|illustrations?|render(ing|ed)?|clip ?art|vector|icons?|infographic|cartoon|figure \d+)\b/i;
const OFFICIAL_TITLE = /\b(Secretary|Minister|President|Senator|Governor|Mayor|Premier|Ambassador|Chancellor|Congress(wo)?man|Commissioner|MP)\b(?!['’]s)/;

/**
 * A modern pool's photos are recent and dated (an undated one may be a scanned brochure), and their names name no
 * museum or old machine: a 2023 photo of a Commodore A590 board is still a 1980s computer.
 */
const MODERN_FROM = 2015;
const OLD_TECH_TITLE =
  /\b(muse(um|o|u)|historic\w*|vintage|retro|antique|obsolete|Commodore|Amiga|Atari|Robotron|BESM|CSIRAC|ZX ?Spectrum|Apple II|Macintosh (Plus|SE|Classic)|PDP|VAX|UNIVAC|Cray|IBM PC|floppy|CRT|Convex|mainframe)\b/i;

/** A saved photo the pool no longer offers: shot at an event, old, drawn or of an official by its title (filters added after it was saved). */
export function unfitTitle(title: string, pool: Pool): boolean {
  const t = title.replace(/_/g, " ");
  return OLD_TITLE.test(t) || NOT_PHOTO_TITLE.test(t) || OFFICIAL_TITLE.test(t) || shotAtEvent(title, pool) || (pool.modern === true && OLD_TECH_TITLE.test(t));
}

function tooOld(photo: Photo, pool: Pool): boolean {
  return pool.modern ? (photo.taken ?? 0) < MODERN_FROM : (photo.taken ?? OLDEST_YEAR) < OLDEST_YEAR;
}

/** Each category's files in turn (first of each, then second of each…), so a large first category cannot fill the pool. */
export function takeTurns(lists: string[][]): string[] {
  const out: string[] = [];
  for (let i = 0; lists.some((list) => i < list.length); i++) for (const list of lists) if (i < list.length) out.push(list[i]!);
  return out;
}

/** A pool's photos: free, landscape JPEGs from its categories (and their first subcategories when few). */
export async function poolPhotos(pool: Pool, cache: ImageCache, size = POOL_SIZE): Promise<Photo[]> {
  const lists: string[][] = [];
  for (const category of pool.categories) {
    const listing = await listCategory(category, cache);
    const files = [...listing.files];
    if (listing.files.length < ENOUGH) {
      for (const sub of listing.subcategories.slice(0, SUBCATEGORIES)) files.push(...(await listCategory(sub, cache)).files);
    }
    lists.push(files);
  }
  const unique = [...new Set(takeTurns(lists))].slice(0, size);
  const found = await findFiles(new Map(unique.map((f) => [f, pool.subject])), cache);
  return unique.flatMap((f) => {
    const photo = found.get(f);
    if (!photo || photo.width < SHOW_WIDTH) return [];
    if (tooOld(photo, pool) || unfitTitle(f.replace(/\.\w+$/, ""), pool)) return [];
    const ratio = photo.width / photo.height;
    if (ratio < NARROWEST || ratio > WIDEST) return [];
    return [{ ...photo, subject: pool.subject, title: f.replace(/\.\w+$/, ""), standIn: true, related: true }];
  });
}

/**
 * The fixed pools' photos, listed and checked once (`src/tools/build-pools.ts`), so an edition asks Commons nothing
 * for them: four machines listing every category at once were refused (HTTP 429) on 21 Nov. Rebuild after changing
 * a topic's categories. A pool missing from the file is listed live.
 */
export const POOL_FILE = "config/photo-pools.json";
export const poolKey = (pool: Pool) => pool.categories.join("|");
let saved: Promise<Record<string, Photo[]>> | null = null;

function savedPools(): Promise<Record<string, Photo[]>> {
  saved ??= readFile(POOL_FILE, "utf8")
    .then((text) => (JSON.parse(text) as { pools?: Record<string, Photo[]> }).pools ?? {})
    .catch(() => ({}));
  return saved;
}

/** Every file in the saved pools (`fileKey`). */
export async function savedPoolFiles(): Promise<Set<string>> {
  return new Set(Object.values(await savedPools()).flatMap((photos) => photos.map((p) => fileKey(p.src))));
}

/** A pool's photos, and whether CLIP has checked them already (true for the saved pools); `savedOnly` lists nothing live. */
export async function poolChoices(pool: Pool, cache: ImageCache, savedOnly = false): Promise<{ photos: Photo[]; checked: boolean }> {
  const fixed = (await savedPools())[poolKey(pool)];
  if (fixed) return { photos: fixed.filter((p) => !unfitTitle(p.title ?? "", pool)).map((p) => ({ ...p, subject: pool.subject })), checked: true };
  return { photos: savedOnly ? [] : await poolPhotos(pool, cache), checked: false };
}

/**
 * Whether a saved pool still offers the file: false once it was pruned, filtered out (`unfitTitle`) or rebuilt away,
 * so a story holding it chooses again. Null for a pool listed live, which is not asked again here.
 */
export async function stillInPool(pool: Pool, isFile: (src: string) => boolean): Promise<boolean | null> {
  const fixed = (await savedPools())[poolKey(pool)];
  if (!fixed) return null;
  return fixed.some((p) => isFile(p.src) && !unfitTitle(p.title ?? "", pool));
}

const NOT_IT = [
  "a map", "a diagram with boxes and lines", "a chart or a graph", "a drawing or an illustration", "a document or a page of text",
  "a close-up portrait photo of a person's face", "an old black and white photograph",
  // 22 Nov 2026: the Justice pool took two postage stamps, a book cover and an engraving of scales.
  "a postage stamp", "a book cover", "an engraving or painting",
];
const LOOKS = 0.24;
/**
 * A diagram that names its subject ("Data Center networks") can match the subject better than "a diagram" does, as
 * CLIP reads the words in it; asked only "a photograph or a drawing?", it tells them apart. Measured 21 Nov on the
 * data-centre and computer pools: every diagram and map scored below -0.012, every photo above.
 */
const PHOTOGRAPH = "a photograph";
const DRAWING = "a diagram, chart or drawing on a white background";
const DRAWN = -0.012;
/**
 * A console or controller photographed on white reads a little like a drawing (28 Nov 2026: DualSense Edge -0.019),
 * yet matches its subject far better: 0.066 above "a drawing". The picture model still refuses real drawings.
 */
const PRODUCT_MARGIN = 0.05;

/**
 * CLIP sees the pool's topic or place in the photo more than a portrait, a map, text, an old photograph or what the
 * pool avoids (`avoid`). Kept a week per pool and file.
 */
export async function showsPool(photo: Photo, pool: Pool, cache: ImageCache): Promise<boolean> {
  const avoid = [...NOT_IT, ...(pool.avoid ?? [])];
  const key = `poolok5:${pool.looks}|${(pool.avoid ?? []).join(",")}${pool.products ? "|products" : ""}|${photo.src}`;
  const known = cache.get<boolean>(key);
  if (known !== undefined) return known;
  const scores = await Promise.all([pool.looks, ...avoid].map((label) => photoScores(label, [photo.src])));
  if (scores.some((s) => s?.[0] == null)) return false;
  const [it, ...others] = scores.map((s) => s![0]!);
  const [photograph, drawing] = await Promise.all([PHOTOGRAPH, DRAWING].map((label) => photoScores(label, [photo.src])));
  const real = (photograph?.[0] ?? 0) - (drawing?.[0] ?? 0) >= DRAWN || (pool.products === true && it! - (drawing?.[0] ?? 0) >= PRODUCT_MARGIN);
  const yes = real && it! >= LOOKS && others.every((o) => it! > o);
  cache.set(key, yes);
  return yes;
}
