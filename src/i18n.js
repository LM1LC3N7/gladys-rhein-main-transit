// -----------------------------------------------------------------------------
// Every text the integration writes, in English and French: the device names
// and summaries (in the language of the configuration), the status and the
// test button (both languages, Gladys picks). Times are shown in Frankfurt
// time; RMV texts (stop names, directions, disruptions) stay as the RMV sends
// them (German or English, setting "Language of the RMV texts").
// -----------------------------------------------------------------------------

import { TIME_ZONE } from './constants.js';

const TEXTS = {
  en: {
    noDeparture: 'No departure',
    nextIn: ({ label, minutes }) => `next: ${label} in ${minutes} min`,
    cancelledCount: ({ count }) => `${count} cancelled`,
    noDisruption: 'No disruption',
    noNext: ({ clock }) => `No departure (read ${clock})`,
    noSecond: ({ clock }) => `No following departure (read ${clock})`,
    departsIn: ({ label, minutes, clock }) => `${label} in ${minutes} min (${clock})`,
    due: ({ label, clock }) => `${label} now (${clock})`,
    scheduled: 'timetable, no real-time data',
    track: ({ track }) => `track ${track}`,
    moreDisruptions: ({ count }) => (count === 1 ? '1 more' : `${count} more`),
    stopDefault: ({ id }) => `RMV stop ${id}`,
    stopNamed: ({ name }) => `${name} (departures)`,
    nextFeature: 'Next departure',
    secondFeature: 'Following departure',
    departuresFeature: 'Departures (30 min)',
    summaryFeature: 'Departures',
    disruptionsFeature: 'Disruptions',
    disruptionTextFeature: 'Disruption',
  },
  fr: {
    noDeparture: 'Aucun départ',
    nextIn: ({ label, minutes }) => `prochain : ${label} dans ${minutes} min`,
    cancelledCount: ({ count }) => (count === 1 ? '1 supprimé' : `${count} supprimés`),
    noDisruption: 'Aucune perturbation',
    noNext: ({ clock }) => `Aucun départ (lu à ${clock})`,
    noSecond: ({ clock }) => `Aucun départ suivant (lu à ${clock})`,
    departsIn: ({ label, minutes, clock }) => `${label} dans ${minutes} min (${clock})`,
    due: ({ label, clock }) => `${label} au départ (${clock})`,
    scheduled: 'horaire théorique, sans temps réel',
    track: ({ track }) => `voie ${track}`,
    moreDisruptions: ({ count }) => (count === 1 ? '1 autre' : `${count} autres`),
    stopDefault: ({ id }) => `Arrêt RMV ${id}`,
    stopNamed: ({ name }) => `${name} (départs)`,
    nextFeature: 'Prochain départ',
    secondFeature: 'Départ suivant',
    departuresFeature: 'Départs (30 min)',
    summaryFeature: 'Départs',
    disruptionsFeature: 'Perturbations',
    disruptionTextFeature: 'Perturbation',
  },
};

export function t(language, key, params = {}) {
  const text = (TEXTS[language] ?? TEXTS.en)[key];
  return typeof text === 'function' ? text(params) : text;
}

function parts(ms) {
  return Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: TIME_ZONE,
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date(ms))
      .map((p) => [p.type, p.value]),
  );
}

/** The hour and minute in Frankfurt time, `"08:05"` (summaries). */
export function formatClock(ms) {
  if (!Number.isFinite(ms)) return '?';
  const p = parts(ms);
  return `${p.hour}:${p.minute}`;
}

const MONTHS = {
  en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  fr: [
    'janv.',
    'févr.',
    'mars',
    'avr.',
    'mai',
    'juin',
    'juil.',
    'août',
    'sept.',
    'oct.',
    'nov.',
    'déc.',
  ],
};

/** A time in Frankfurt time: "Dec 3, 14:05 (Frankfurt)" / "3 déc., 14 h 05 (heure de Francfort)". */
export function formatTime(ms, language) {
  if (!Number.isFinite(ms)) return '?';
  const p = parts(ms);
  const month = Number(p.month);
  if (language === 'fr') {
    return `${Number(p.day)} ${MONTHS.fr[month - 1]}, ${p.hour} h ${p.minute} (heure de Francfort)`;
  }
  return `${MONTHS.en[month - 1]} ${Number(p.day)}, ${p.hour}:${p.minute} (Frankfurt)`;
}

const ERRORS = {
  stop_invalid: {
    en: 'is not an RMV stop id (6 to 9 digits, e.g. 3000010)',
    fr: "n'est pas un identifiant d'arrêt RMV (6 à 9 chiffres, ex. 3000010)",
  },
  lines_invalid: {
    en: 'holds an invalid line (letters and digits only, comma separated, e.g. S8, U4, 51)',
    fr: 'contient une ligne invalide (lettres et chiffres seulement, séparées par des virgules, ex. S8, U4, 51)',
  },
  lines_too_many: { en: 'names more than 8 lines', fr: 'nomme plus de 8 lignes' },
  name_invalid: {
    en: 'is invalid (60 characters at most, no control character)',
    fr: 'est invalide (60 caractères au plus, sans caractère de contrôle)',
  },
  refresh: {
    en: 'must be a whole number of seconds between 60 and 900 (120 used)',
    fr: 'doit être un nombre entier de secondes entre 60 et 900 (120 utilisé)',
  },
  budget: {
    en: 'must be a whole number between 200 and 5000 (4000 used)',
    fr: 'doit être un nombre entier entre 200 et 5000 (4000 utilisé)',
  },
  window_time: {
    en: 'is not a time HH:MM (00:00 to 23:59, Berlin time): reads all day',
    fr: "n'est pas une heure HH:MM (00:00 à 23:59, heure de Berlin) : lecture toute la journée",
  },
  window_pair: {
    en: 'is empty while the other end of the reading window is set: reads all day',
    fr: "est vide alors que l'autre bout de la plage de lecture est rempli : lecture toute la journée",
  },
  window_empty: {
    en: 'equals the start of the reading window: reads all day',
    fr: 'est égal au début de la plage de lecture : lecture toute la journée',
  },
  key_invalid: {
    en: 'is not an RMV access key (letters, digits and dashes only): not used',
    fr: "n'est pas une clé d'accès RMV (lettres, chiffres et tirets seulement) : non utilisée",
  },
};

/** "Field stop1_id is ..." in both languages. */
export function configErrors(errors) {
  const line = (lang) =>
    errors
      .map(
        (e) =>
          `${lang === 'fr' ? 'Le champ' : 'Field'} ${e.field} ${ERRORS[e.code]?.[lang] ?? e.code}`,
      )
      .join('; ');
  return { en: line('en'), fr: line('fr') };
}

const FAILURES = {
  network: { en: 'the RMV could not be reached', fr: 'RMV injoignable' },
  timeout: { en: 'the RMV did not answer in time', fr: "le RMV n'a pas répondu à temps" },
  rate: { en: 'the RMV asked to slow down (429)', fr: 'le RMV demande de ralentir (429)' },
  server: { en: 'RMV server error', fr: 'erreur du serveur du RMV' },
  http: { en: 'unexpected answer from the RMV', fr: 'réponse inattendue du RMV' },
  api_error: { en: 'the RMV refused the request', fr: 'le RMV a refusé la requête' },
  format: { en: 'RMV answer not readable', fr: 'réponse du RMV illisible' },
  too_big: { en: 'RMV answer too large', fr: 'réponse du RMV trop grande' },
  unreadable: {
    en: 'the RMV sends departures that cannot be read (its format may have changed), nothing published',
    fr: 'le RMV envoie des départs illisibles (son format a peut-être changé), rien publié',
  },
  no_date: {
    en: 'the RMV answer carries no usable time, nothing published',
    fr: "la réponse du RMV n'a pas d'heure utilisable, rien publié",
  },
  stale: {
    en: 'the RMV real-time data is not updated (frozen feed), nothing published',
    fr: 'les données temps réel du RMV ne sont plus mises à jour (flux figé), rien publié',
  },
  clock: {
    en: 'the time of the RMV answer differs from the clock of this machine (set the clock of the machine, or a cache serves an old answer): nothing published',
    fr: "l'heure de la réponse du RMV diffère de l'horloge de cette machine (réglez l'horloge de la machine, ou un cache sert une vieille réponse) : rien publié",
  },
  stop_missing: {
    en: 'the RMV does not know this stop id: check it (asked again in 30 min)',
    fr: "le RMV ne connaît pas cet identifiant d'arrêt : vérifiez-le (redemandé dans 30 min)",
  },
  stop_unchecked: {
    en: 'no departure, and no departure has confirmed this stop id yet: nothing published',
    fr: "aucun départ, et aucun départ n'a encore confirmé cet identifiant d'arrêt : rien publié",
  },
  no_key: {
    en: 'no RMV access key in the configuration',
    fr: "aucune clé d'accès RMV dans la configuration",
  },
  key_refused: {
    en: 'the RMV refused the access key: nothing is sent with it until the key changes or the button "Show the last read / retry the key" succeeds',
    fr: "le RMV a refusé la clé d'accès : plus rien n'est envoyé avec elle tant que la clé ne change pas ou que le bouton « Voir la dernière lecture / réessayer la clé » ne réussit pas",
  },
  quota: {
    en: 'the RMV says the quota of the key is spent',
    fr: 'le RMV dit que le quota de la clé est épuisé',
  },
  budget: {
    en: 'the daily budget of the key is spent (setting "Daily budget")',
    fr: 'le budget quotidien de la clé est épuisé (réglage « Budget quotidien »)',
  },
  hourly: {
    en: 'the hourly cap of the key is reached (540 requests in this hour, the RMV allows 600)',
    fr: 'le plafond horaire de la clé est atteint (540 requêtes dans cette heure, le RMV en permet 600)',
  },
  paused: { en: 'not read (pause)', fr: 'non lu (pause)' },
};

export function failure(kind, status, lang) {
  const text = FAILURES[kind]?.[lang] ?? FAILURES.http[lang];
  const full = status && ['http', 'server'].includes(kind) ? `${text} (HTTP ${status})` : text;
  return full.charAt(0).toUpperCase() + full.slice(1);
}

/** The bilingual messages of the status and the test button. */
export const M = {
  starting: {
    en: 'Starting: the first read of the RMV comes shortly.',
    fr: 'Démarrage : la première lecture du RMV arrive sous peu.',
  },
  configRetry: ({ seconds }) => ({
    en: `The configuration could not be read from Gladys; next try in ${seconds} s.`,
    fr: `La configuration n'a pas pu être lue dans Gladys ; nouvel essai dans ${seconds} s.`,
  }),
  noWatch: {
    en: 'No valid stop: fill in an RMV stop id (e.g. 3000010 for Frankfurt (Main) Hauptbahnhof).',
    fr: "Aucun arrêt valide : renseignez un identifiant d'arrêt RMV (ex. 3000010 pour Frankfurt (Main) Hauptbahnhof).",
  },
  busy: {
    en: 'A read is in progress: press again in a few seconds.',
    fr: 'Une lecture est en cours : appuyez de nouveau dans quelques secondes.',
  },
};

/** The device name: the name typed, else the RMV name, else its id. */
export function watchLabel(watch, language, name = null) {
  if (watch.name) return watch.name;
  if (name) return t(language, 'stopNamed', { name });
  return t(language, 'stopDefault', { id: watch.id });
}
