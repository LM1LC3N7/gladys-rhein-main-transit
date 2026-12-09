# Rhein-Main Transit (RMV data)

Les **prochains départs** (S-Bahn, U-Bahn, tram, bus, trains régionaux) à
quatre arrêts au plus du réseau Rhein-Main-Verkehrsverbund (Francfort,
Wiesbaden, Darmstadt, Mayence et le reste de la Hesse desservi par le RMV), et
les **messages de perturbation** que le RMV y joint, dans Gladys.
Source des données : RMV (Rhein-Main-Verkehrsverbund GmbH).

Cette intégration n'est pas officielle : elle n'a aucun lien avec le
Rhein-Main-Verkehrsverbund, qui ne l'approuve ni ne la soutient, et ce n'est
pas une source officielle. Vérifiez sur rmv.de ou aux afficheurs avant de
partir. Elle n'a **jamais été testée avec une vraie clé** ni sur une vraie
installation de Gladys par son auteur : l'API du RMV a été simulée d'après son
schéma publié (`rest-2.39.xsd`) et les réponses d'erreur qu'elle donne sans
clé valable.

## Mise en route

1. **Demandez votre clé d'accès personnelle** sur la
   [page RMV Open Data](https://www.rmv.de/s/de/rmv-open-data) (formulaire, avec
   l'usage prévu, par ex. « domotique, départs à mes arrêts »). La clé est
   gratuite, personnelle et révocable ; le RMV peut la refuser. Lisez ses
   [conditions d'utilisation](https://www.rmv.de/s/de/rmv-open-data/nutzungsbedingung)
   (en allemand) : entre autres, la clé ne doit être transmise à personne, les
   données servent seulement à l'information des voyageurs, et une clé inutilisée
   pendant 180 jours est supprimée. **En demandant votre clé, vous acceptez ces
   conditions : leurs obligations (usage, quotas, mention de la source, version
   de test demandée par le RMV, etc.) sont les vôtres**, comme titulaire de la
   clé (§4 c : un accès par utilisateur).
2. **Trouvez les identifiants d'arrêt.** Un identifiant d'arrêt RMV a 6 à 9
   chiffres (ex. 3000010 pour Frankfurt (Main) Hauptbahnhof). Il figure dans
   l'adresse d'une page d'arrêt de rmv.de, et la recherche de lieux de l'API
   (`location.name`) le donne.
3. **Installez l'intégration**, saisissez la clé et les identifiants dans sa
   configuration, puis enregistrez. Ouvrez l'onglet **Découverte** et cliquez
   sur **Ajouter** pour chaque arrêt. Son nom devient le nom RMV (« Frankfurt
   (Main) Hauptbahnhof tief (départs) ») après la première lecture, sauf si vous
   en avez saisi un.

**Un appareil par arrêt.** Un appareil appartient à un emplacement et à son
identifiant : si vous saisissez un autre identifiant dans un emplacement,
l'intégration propose un nouvel appareil ; l'ancien n'est plus mis à jour et
garde ses dernières valeurs (la page de configuration l'indique sous « Plus mis
à jour » : supprimez-le dans Gladys). Changer le filtre de lignes garde
l'appareil. Le filtre prend les lignes telles que le RMV les nomme, séparées
par des virgules : `S8, U4, 51` (une ligne de bus correspond par son numéro ou
par son nom « Bus 51 »).

## Ce que montre chaque appareil

| Fonction         | Type     | Contenu                                                                                                                                                                         |
| ---------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Prochain départ  | texte    | « S8 → Wiesbaden Hauptbahnhof dans 5 min (08:19, +1 min, voie 103) » ; « au départ » quand il part ; « horaire théorique, sans temps réel » si le RMV n'a pas d'heure en direct |
| Départ suivant   | texte    | la même chose pour le suivant                                                                                                                                                   |
| Départs (30 min) | compteur | pour les scènes, par ex. « supérieur à 0 »                                                                                                                                      |
| Départs          | texte    | « 08:14 · S8 → Wiesbaden Hauptbahnhof 5, 20 min · U4 → Enkheim 11 min · 1 supprimé »                                                                                            |
| Perturbations    | compteur | les messages de perturbation actifs de l'arrêt et de ses départs (après le filtre de lignes)                                                                                    |
| Perturbation     | texte    | le message le plus important (plus petite priorité RMV) et combien d'autres                                                                                                     |

Les heures sont celles de Francfort, en temps réel quand le RMV les a. Chaque
lecture publie toutes les valeurs : un départ disparu devient « Aucun départ
suivant (lu à 08:16) », jamais un nombre laissé en place. Un départ supprimé
n'est pas un départ : il est compté à part dans le résumé. Une lecture en
échec, périmée ou illisible ne publie **rien** (pas de 0) : la page de
configuration dit pourquoi et depuis quand. Quand les données temps réel du RMV
n'ont pas changé depuis 15 minutes (`planRtTs`), ou que ce repère est là mais illisible, rien
n'est publié non plus (sans repère, rien ne prouve que le flux est vieux : le tableau est publié).

Le déclencheur de scène **Nouvelle perturbation RMV à un arrêt** part une fois
pour un message vu pour la première fois à un arrêt suivi, s'il a commencé ou
changé dans les dernières 24 heures (la première lecture apprend seulement les
messages déjà là ; 10 événements par lecture au plus).

## Requêtes et quotas

- Une requête par arrêt et par lecture (les messages de perturbation viennent
  dans la même réponse), une à la fois, à 2 s d'écart au moins. Intervalle de
  lecture : 120 s par défaut (60 à 900).
- Les conditions d'utilisation du RMV permettent
  **600 requêtes par heure et 5 000 par jour** par clé. L'intégration tient un **budget quotidien** (4 000
  par défaut, 5 000 au plus, réglage « Budget quotidien », pour le cas où la
  même clé sert à autre chose) et un plafond de 540 requêtes par heure d'horloge.
  Elle compte les requêtes du jour et de l'heure de Berlin, écrit les comptes
  dans `/data` avant chaque requête (un redémarrage les garde), et allonge
  l'intervalle de lecture quand les lectures prévues ne tiendraient pas dans
  90 % du budget (le statut dit « Lectures toutes les N s »). Quatre arrêts à
  120 s font 2 880 requêtes par jour.
- **Plage de lecture** (facultative, réglages « Lire à partir de » et « Lire
  jusqu'à », heure de Berlin, HH:MM) : les conditions du RMV demandent des
  informations horaires « sur demande » (§4 e). En dehors de la plage, aucune
  requête n'est envoyée ; les appareils gardent leurs dernières valeurs avec
  l'heure de leur lecture, et le statut dit « Hors de la plage de lecture ».
  Une lecture part dès l'ouverture de la plage (jamais moins d'un intervalle
  après la précédente). Fin exclue ; une plage peut passer minuit (22:00 à
  01:00) ; les deux vides : toute la journée ; une seule remplie, une heure
  invalide ou deux heures égales : refusée, nommée dans le statut, lecture
  toute la journée. Les changements d'heure suivent l'heure de Berlin (une
  plage qui commence dans l'heure sautée au printemps s'ouvre une heure plus tard ce
  jour-là). Avec une plage, le budget quotidien est réparti sur
  sa seule durée (plus une heure pour les jours de changement d'heure).
- Si le RMV dit que le quota de la clé est épuisé (`API_QUOTA`), les lectures
  s'arrêtent une heure, puis deux, jusqu'à 6 heures. Un 429, une erreur du
  serveur ou une réponse inattendue suspendent les lectures de 1 ou 2 minutes,
  doublées jusqu'à 6 heures.
- Si le RMV **refuse la clé** (`API_AUTH` avec un HTTP 401 ou 403, ou dans sa
  réponse), plus rien n'est envoyé avec elle, même après un redémarrage, tant
  que vous ne saisissez pas une autre clé ou n'appuyez pas sur **Voir la
  dernière lecture / réessayer la clé**, qui envoie une requête avec elle (60 s
  au moins après la précédente). Un succès lève le refus. Tout autre HTTP 401
  ou 403 n'est pas pris pour un refus : il suspend les lectures.
- Un identifiant d'arrêt inconnu (`SVC_LOC`) est signalé sur la page de
  configuration et redemandé au bout de 30 minutes ; les autres arrêts
  continuent.
- Un redémarrage, une reconnexion, une configuration enregistrée sans
  changement et la Découverte ne lisent jamais plus tôt que l'intervalle. Le
  bouton ne lit que pour réessayer une clé refusée, comme dit plus haut,
  y compris en dehors de la plage de lecture.

## Votre clé

La clé est gardée par Gladys dans sa base, jamais réaffichée, et envoyée
seulement au RMV (dans l'adresse de chaque requête, comme l'API l'exige).
L'intégration ne l'écrit jamais dans ses journaux, son statut ni `/data` ; le
texte d'erreur du RMV, qui répète la clé, n'est jamais gardé ni affiché. Elle garde dans
`/data` deux empreintes salées de 8 bits d'une clé refusée (65 536 valeurs
possibles, partagées par d'innombrables clés), juste assez pour reconnaître
« une autre clé » après un redémarrage, et une empreinte salée de 8 bits de la
clé à côté des comptes de requêtes (256 valeurs possibles), pour les remettre
à zéro avec une autre clé.

## Dépannage

Le message en haut de la page de configuration dit où en est chaque arrêt et
combien de requêtes la clé a utilisées aujourd'hui. Messages courants :

- « Le RMV ne connaît pas cet identifiant d'arrêt » : vérifiez l'identifiant ;
  redemandé au bout de 30 minutes.
- « Aucun départ n'a encore confirmé cet identifiant d'arrêt » : le tableau est
  vide et aucun départ n'y a encore été vu ; rien n'est publié tant qu'il n'y
  en a pas.
- « Diffère de l'horloge de cette machine » : réglez l'horloge de la machine
  qui fait tourner Gladys.

## Conditions d'utilisation

Les données sont utilisées selon les conditions d'utilisation de la
RMV-Auskunft-API (Rhein-Main-Verkehrsverbund GmbH) : gratuites, révocables à
tout moment, sans garantie, pour l'information des voyageurs seulement, avec la
clé propre de chaque utilisateur depuis son propre Gladys. Chaque utilisateur
est titulaire de sa clé : en la demandant, il accepte les
[conditions RMV Open Data](https://www.rmv.de/s/de/rmv-open-data/nutzungsbedingung),
et leurs obligations sont les siennes. Source des données : RMV (mention texte ;
aucun logo du RMV n'est utilisé).

RMV et son logo sont des marques de leur titulaire. Cette intégration est non officielle, sans lien avec le titulaire de RMV ni approuvée par lui.
