import type { Quiz } from "../lib/quiz.js";
import { describe, type Day, type Forecast } from "../lib/weather.js";
import { SITE_NAME, esc, page } from "./html.js";

const WEATHER_CREDIT = `Forecasts from <a href="https://open-meteo.com/" rel="noopener">Open-Meteo.com</a> (<a href="https://creativecommons.org/licenses/by/4.0/" rel="noopener license">CC BY 4.0</a>). For warnings, check the <a href="https://www.bom.gov.au/australia/warnings/" rel="noopener">Bureau of Meteorology</a>.`;
const QUIZ_CREDIT = `Questions from the <a href="https://opentdb.com/" rel="noopener">Open Trivia Database</a>, <a href="https://creativecommons.org/licenses/by-sa/4.0/" rel="noopener license">CC BY-SA 4.0</a>.`;

const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const QUIZ_WEEKDAY = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const QUIZ_MONTH = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** The quiz's Perth date, as "Friday 13 November". The stored day is already that calendar date. */
function quizDate(day: string): string {
  const [year, month, date] = day.split("-").map(Number);
  if (!year || !month || !date) return day;
  const utc = new Date(Date.UTC(year, month - 1, date));
  return `${QUIZ_WEEKDAY[utc.getUTCDay()]} ${date} ${QUIZ_MONTH[month - 1]}`;
}

/** "Tue 10"; site.js turns the reader's own today into "Today". */
function dayLabel(date: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  return `${WEEKDAY[d.getUTCDay()]} ${d.getUTCDate()}`;
}

function dayItem(day: Day, wide: boolean): string {
  const w = describe(day.code, day.mm);
  const rain = day.rain >= 10 ? `${day.rain}%${wide && day.mm >= 1 ? `, ${day.mm} mm` : ""}` : "";
  return `<li data-date="${day.date}"><span class="wx-day">${dayLabel(day.date)}</span><span class="wx-icon" role="img" aria-label="${w.text}">${w.icon}</span>${wide ? `<span class="wx-text">${w.text}</span>` : ""}<span class="wx-t"><b>${day.max}°</b> ${day.min}°</span><span class="wx-rain">${rain ? `<span class="visually-hidden">Chance of rain </span>${rain}` : ""}</span></li>`;
}

function days(f: Forecast, wide: boolean, hidden: boolean): string {
  return `<ol class="wx-days" data-city="${f.city.id}"${hidden ? " hidden" : ""}>${f.days.map((d) => dayItem(d, wide)).join("")}</ol>`;
}

/**
 * Front-page strip: every capital's week is in the page; site.js shows the reader's city (from their time zone or
 * their last choice). Without scripts, Perth shows.
 */
export function weatherStrip(forecasts: Forecast[] | null, root: string): string {
  if (!forecasts) return "";
  const options = forecasts.map((f) => `<option value="${f.city.id}" data-tz="${esc(f.city.timeZones.join(" "))}">${esc(f.city.name)} (${f.city.state})</option>`).join("");
  return `<section class="wx wx-art" aria-labelledby="h-wx" data-wx>
<div class="wx-head"><h2 id="h-wx">Weather <span class="wx-name" data-wx-name>${esc(forecasts[0]!.city.name)}</span></h2><label class="wx-change">Change <select data-wx-select>${options}</select></label><a class="wx-all" href="${root}weather/">All capitals →</a></div>
${forecasts.map((f, n) => days(f, false, n > 0)).join("")}
<p class="wx-credit">${WEATHER_CREDIT}</p>
</section>`;
}

export function renderWeather(forecasts: Forecast[] | null, updated: Date): string {
  const root = "../";
  const cities = forecasts
    ? forecasts.map((f) => `<section class="wx wx-city" id="${f.city.id}" aria-labelledby="h-${f.city.id}"><h2 id="h-${f.city.id}">${esc(f.city.name)} <span class="wx-state">${f.city.state}</span></h2>${days(f, true, false)}</section>`).join("")
    : `<p class="callout">The forecast couldn't be loaded for this edition. It will be back next edition.</p>`;
  const body = `<article class="weather">
<header class="wx-hero">
<p class="fact-label">Every capital city</p>
<h1>7-day weather</h1>
<p class="note">Highs and lows in °C, with the chance of rain when it is 10% or more. Updated with every edition.</p>
</header>
${cities}
<p class="wx-credit">${WEATHER_CREDIT}</p>
</article>`;
  return page({ title: `Weather | ${SITE_NAME}`, description: "Seven-day forecasts for every Australian capital city.", root, active: "weather", body, updated });
}

/** A box beside "On this day" and the Daily Chuckle on the front page. */
export function quizBox(quiz: Quiz | null, root: string): string {
  if (!quiz) return "";
  const topics = [...new Set(quiz.questions.map((q) => q.category))].slice(0, 3);
  const chips = topics.map((topic) => `<li>${esc(topic)}</li>`).join("");
  return `<div class="fact fact-art fact-quiz">
<div class="fact-head"><p class="fact-label">Daily quiz</p><p class="quiz-mark" aria-hidden="true">10</p></div>
<div class="fact-body">
<p class="fact-title">The SMP Quiz</p>
<ul class="quiz-topics">${chips}</ul>
<p class="fact-text">Three easy, three medium, three hard and one random, new at midnight Perth time. Your score stays on this device.</p>
<p class="quiz-play"><a class="quiz-go" href="${root}quiz/">Play today's quiz</a></p>
</div>
</div>`;
}

export function renderQuiz(quiz: Quiz | null, updated: Date): string {
  const root = "../";
  const letters = ["A", "B", "C", "D"];
  const questions = quiz
    ? `<header class="quiz-hero">
<p class="quiz-mark" aria-hidden="true">10</p>
<div>
<p class="fact-label">Daily quiz</p>
<h1>${esc(quizDate(quiz.day))}</h1>
<p class="note">Three easy, three medium, three hard and one random. Pick an answer to see if you're right. Your score stays on this device only.</p>
</div>
</header>
<p class="quiz-score" data-quiz-score aria-live="polite"></p>
<ol class="quiz" data-quiz="${quiz.day}">${quiz.questions
        .map(
          (q, n) => `<li class="q" data-correct="${q.correct}">
<p class="q-meta"><span class="q-cat">${esc(q.category)}</span> ${q.random ? `<span class="q-diff q-diff-random">random</span>` : `<span class="q-diff q-diff-${q.difficulty}">${q.difficulty}</span>`}</p>
<p class="q-text" id="q${n}">${esc(q.question)}</p>
<div class="q-answers" role="group" aria-labelledby="q${n}">${q.answers.map((a, i) => `<button type="button" data-i="${i}"><span class="q-letter">${letters[i]}</span> ${esc(a)}</button>`).join("")}</div>
<p class="q-result" aria-live="polite"></p>
<noscript><details><summary>Show answer</summary><p>${letters[q.correct]}: ${esc(q.answers[q.correct]!)}</p></details></noscript>
</li>`,
        )
        .join("")}</ol>`
    : `<p class="callout">Today's quiz couldn't be loaded. Try again after the next edition.</p>`;
  const body = `<article class="quiz-page">
${questions}
<p class="wx-credit">${QUIZ_CREDIT}</p>
</article>`;
  return page({ title: `Daily quiz | ${SITE_NAME}`, description: "Ten general-knowledge questions, new every day.", root, active: "quiz", body, updated });
}
