// =========================================================
// Stuff to go — le « cerveau » de l'appli.
// Plan du fichier :
//   1. Réglages de base et données
//   2. Stockage (Firebase, ou mode démo local)
//   3. Navigation entre les écrans
//   4. Affichage de chaque écran
//   5. Actions (cocher, ajouter, supprimer...)
//   6. Export / import Excel
//   7. Démarrage
// =========================================================

import { initializeApp } from "https://www.gstatic.com/firebasejs/12.4.0/firebase-app.js";
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect,
  onAuthStateChanged, signOut
} from "https://www.gstatic.com/firebasejs/12.4.0/firebase-auth.js";
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  doc, onSnapshot, setDoc, serverTimestamp
} from "https://www.gstatic.com/firebasejs/12.4.0/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";
import { chargerExcelJS, ajouterFeuille, telechargerClasseur, lireClasseur, lireFeuille } from "./excel-style.js";
import { COULEURS, ICONES_CHOIX, iconeObjet, iconeListe, iconeContenant, simplifier } from "./icones.js";
import {
  aCoche, attrape, lache, lance, toutEstPret, ajoute, contenantFini, cran, toutDecoche,
  animationsCompletes, lireReglage, changerReglage, peutVibrer
} from "./feeling.js";
import { METEOS, nomMeteo, SEUILS_DEFAUT, rechercherVille, chargerMeteo, evaluer, iconeTemps } from "./meteo.js";

// ---------- 1. Réglages de base et données ----------

const VERSION = "v1.4.5";
const NOM_APPLI = "app-stuff-to-go";   // nom du dossier dans Firestore et des fichiers Excel

// Toutes les données de l'appli tiennent dans un seul objet « etat » :
//   poches    : réglages du contenant fixe « Poches »     { couleur, icone }
//   sacs      : mes sacs, dans l'ordre d'affichage        [{ id, nom, couleur, icone }]
//   listes    : mes listes par endroit                    [{ id, nom, icone, objets: [objet] }]
//               objet = { id, nom, qte, sac, icone, meteo, facultatif }
//               meteo : vide = toujours ; sinon "pluie", "froid"... = seulement si cette météo est cochée
//               facultatif : true = proposé dans la fenêtre « Tu prends aussi ? »
//   toujours  : liste spéciale « Toujours proposés » (objets facultatifs à chaque sortie) { objets: [objet] }
//   meteo     : { ville: { nom, detail, lat, lon } ou null, seuils: { pluie, froid, chaud, vent },
//                 jour: "AAAA-MM-JJ", choix: [météos cochées à la main ce jour-là] ou null (= auto) }
//   selection : les listes cochées sur l'accueil, dans l'ordre où je les ai cochées
//   coches    : les objets déjà pris (par leur nom en minuscules)
//   ponctuel  : changements « juste pour cette sortie », effacés par « Tout décocher »
//               { ajouts: [objets en plus], retraits: [noms en minuscules des objets enlevés],
//                 ordre: [noms dans l'ordre rangé], deplaces: [{ cle, sac }] (sac changé en rangeant),
//                 facultatifs: [noms des facultatifs pris aujourd'hui], vus: [facultatifs déjà proposés] }
// Les « icone » sont facultatives : sans choix de ma part, l'appli devine d'après le nom.
const ponctuelVide = () => ({ ajouts: [], retraits: [], ordre: [], deplaces: [], facultatifs: [], vus: [] });
let etat = etatVide();

function etatVide() {
  return {
    poches: { couleur: "jaune" },
    sacs: [{ id: "sac-a-dos", nom: "Sac à dos", couleur: "bleu" }],
    listes: [], selection: [], coches: [],
    toujours: { objets: [] },
    meteo: { ville: null, seuils: { ...SEUILS_DEFAUT }, jour: "", choix: null },
    ponctuel: ponctuelVide(),
    idees: ""             // Réglages › Notes : idées d'amélioration (bloc-notes libre)
  };
}

// Remet d'aplomb des données venues d'ailleurs (Firebase, ancienne version...)
// Ex. : un sac créé en v0.1 n'a pas de couleur → on lui en donne une, dans l'ordre.
function normaliser(d) {
  const sacs = Array.isArray(d.sacs) ? d.sacs : [];
  const tableau = v => Array.isArray(v) ? v : [];
  const m = d.meteo || {};
  return {
    poches: { couleur: "jaune", ...(d.poches || {}) },
    sacs: sacs.map((s, i) => ({ ...s, couleur: s.couleur || COULEURS[(i + 1) % COULEURS.length] })),
    listes: tableau(d.listes).map(l => ({ ...l, objets: tableau(l.objets) })),
    selection: tableau(d.selection),
    coches: tableau(d.coches),
    toujours: { objets: tableau(d.toujours?.objets) },
    idees: typeof d.idees === "string" ? d.idees : "",
    meteo: {
      ville: m.ville && typeof m.ville.lat === "number" ? m.ville : null,
      seuils: { ...SEUILS_DEFAUT, ...(m.seuils || {}) },
      jour: m.jour || "",
      choix: Array.isArray(m.choix) ? m.choix : null
    },
    ponctuel: {
      ajouts: tableau(d.ponctuel?.ajouts),
      retraits: tableau(d.ponctuel?.retraits),
      ordre: tableau(d.ponctuel?.ordre),
      deplaces: tableau(d.ponctuel?.deplaces),
      facultatifs: tableau(d.ponctuel?.facultatifs),
      vus: tableau(d.ponctuel?.vus)
    }
  };
}

// Petit identifiant unique pour chaque élément (ex. "k3f9x2a1")
const nouvelId = () => Math.random().toString(36).slice(2, 10);
// Clé d'un objet : son nom en minuscules, sans espaces autour.
// « Clés » et « clés » sont donc le même objet.
const cle = nom => nom.trim().toLowerCase();
const $ = id => document.getElementById(id);
// Planche des icônes (fichier SVG qui contient tous les dessins)
const PLANCHE = "icones/tabler.svg#";
// Transforme l'état en texte, toujours dans le même ordre (Firestore peut renvoyer
// les champs dans un autre ordre) : sert à voir si quelque chose a vraiment changé.
const enTexte = v => JSON.stringify(v, (k, x) =>
  x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort()) : x);

// Tous les contenants, dans l'ordre : Poches (fixe) puis mes sacs
const contenants = () => [{ id: "poches", nom: "Poches", ...etat.poches }, ...etat.sacs];
const SANS_SAC = { id: "?", nom: "Sans sac", couleur: "gris", icone: "point" };
const nomContenant = id => (contenants().find(c => c.id === id) || SANS_SAC).nom;
// Cadre à part « Spécial Météo » : les objets marqués pluie, froid... s'y rangent
// (ils gardent quand même leur vrai contenant, affiché en petite étiquette)
// Nom réservé de « Toujours proposés » dans le fichier Excel
const NOM_TOUJOURS = "(Toujours proposés)";
const SPECIAL_METEO = { id: "meteo", nom: "Spécial Météo", couleur: "turquoise", icone: "umbrella" };
// La liste spéciale « Toujours proposés » se modifie comme une liste normale (#liste=toujours)
const listeToujours = () => ({ id: "toujours", nom: "Toujours proposés", objets: etat.toujours.objets, special: true });
const trouverListe = id => id === "toujours" ? listeToujours() : etat.listes.find(l => l.id === id);

// --- Météo du jour ---
// Date du jour « AAAA-MM-JJ » (heure du téléphone)
const aujourdhui = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
let meteoDonnees = null;   // dernière météo reçue d'Open-Meteo (ou null)
let meteoEtat = "";        // "", "chargement", "erreur"
// Météos cochées : mon choix à la main du jour s'il existe, sinon ce que dit la météo auto
function meteosActives() {
  const m = etat.meteo;
  if (m.jour === aujourdhui() && m.choix) return m.choix;
  return meteoDonnees && meteoDonnees.jour === aujourdhui() ? evaluer(meteoDonnees, m.seuils) : [];
}

// ---------- 2. Stockage ----------
// Mode démo (adresse se terminant par ?demo) : données gardées dans ce navigateur
// seulement, sans connexion. Sert à tester l'appli sans compte.
const MODE_DEMO = new URLSearchParams(location.search).has("demo");

let refDoc = null;          // emplacement de mes données dans Firestore
let auth = null;
let dernierJSON = "";       // pour ne pas tout redessiner si rien n'a changé

// Enregistre l'état. Firestore garde l'écriture en attente si on est hors ligne,
// et l'envoie tout seul au retour du réseau. La dernière modification gagne.
let videHorsLigne = false;  // données pas encore reçues (1er lancement sans réseau)
let texteCompte = "";       // Réglages › Compte
let charge = false;         // true dès la 1re réponse de Firestore : avant, etat est vide et l'écrire remplacerait tout
function sauver() {
  if (!charge && !MODE_DEMO) { afficherToast("Chargement : réessaie dans un instant", null); return; }
  // Écrire maintenant écraserait mes vraies données au retour du réseau
  if (videHorsLigne) { afficherToast("Hors ligne : attends le réseau pour modifier", null); return; }
  dernierJSON = enTexte(etat);
  if (MODE_DEMO) {
    try { localStorage.setItem("stuff-demo", dernierJSON); } catch (e) { /* stockage plein ou bloqué */ }
    return;
  }
  if (!refDoc) return;
  setDoc(refDoc, { ...etat, maj: serverTimestamp() }).catch(err => {
    console.error(err);
    afficherToast("Échec de l'enregistrement", null);
  });
}

function demarrerFirebase() {
  const app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  // Cache local permanent : l'appli fonctionne hors ligne avec la dernière copie connue
  const db = initializeFirestore(app, {
    ignoreUndefinedProperties: true, // un champ vide ne bloque pas l'enregistrement
    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() })
  });

  onAuthStateChanged(auth, user => {
    if (!user) { montrer("connexion"); return; }
    texteCompte = `Connecté : ${user.displayName || user.email}`;
    // Mes données : users/{mon uid}/app-stuff-to-go/donnees
    refDoc = doc(db, "users", user.uid, NOM_APPLI, "donnees");
    onSnapshot(refDoc, { includeMetadataChanges: true }, snap => {
      majSynchro(snap.metadata);
      charge = true;
      if (!snap.exists()) {
        // Première utilisation : on crée les données de départ.
        // Seulement si la réponse vient vraiment du serveur, sinon on risquerait
        // d'écraser mes vraies données en étant hors ligne.
        if (!snap.metadata.fromCache) { videHorsLigne = false; GardeFiche.horsLigne(false); etat = etatVide(); sauver(); router(); }
        // Hors ligne et rien en mémoire : appli vide + bandeau (sinon écran blanc), sans rien enregistrer
        else if (!dernierJSON) { videHorsLigne = true; GardeFiche.horsLigne(true); etat = etatVide(); router(); }
        return;
      }
      if (videHorsLigne) { videHorsLigne = false; GardeFiche.horsLigne(false); }
      const recu = normaliser(snap.data());
      const json = enTexte(recu);
      if (json === dernierJSON) return; // rien de neuf (souvent : mon propre enregistrement)
      etat = recu;
      NotesIdees.maj(etat.idees); // Réglages › Notes : un autre appareil a pu les changer
      dernierJSON = json;
      router();
      majMeteo(); // la ville a pu changer (ou c'est le premier chargement)
    });
  });
}

function demarrerDemo() {
  try { etat = normaliser(JSON.parse(localStorage.getItem("stuff-demo")) || etatVide()); }
  catch (e) { etat = etatVide(); }
  texteCompte = "Mode démo : données gardées sur cet appareil seulement.";
  majSynchro(null);
  router();
  majMeteo();
}

async function seConnecter() {
  const fournisseur = new GoogleAuthProvider();
  $("connexion-erreur").hidden = true;
  try {
    await signInWithPopup(auth, fournisseur);
  } catch (err) {
    // Si la fenêtre de connexion est bloquée, on passe par une redirection
    if (err.code === "auth/popup-blocked" || err.code === "auth/operation-not-supported-in-this-environment") {
      signInWithRedirect(auth, fournisseur);
    } else if (err.code !== "auth/popup-closed-by-user" && err.code !== "auth/cancelled-popup-request") {
      $("connexion-erreur").textContent = "Connexion impossible : " + err.message;
      $("connexion-erreur").hidden = false;
    }
  }
}

// Indicateur de synchro : synchronisé / en attente / hors ligne
let metaSynchro = null;
function majSynchro(meta) {
  if (meta !== undefined) metaSynchro = meta;
  let etatSynchro = "ok", ic = "cloud-check", texte = "Synchronisé";
  if (!navigator.onLine) { etatSynchro = "off"; ic = "cloud-off"; texte = "Hors ligne"; }
  else if (metaSynchro && metaSynchro.hasPendingWrites) { etatSynchro = "attente"; ic = "cloud-up"; texte = "En attente"; }
  if (MODE_DEMO) { etatSynchro = "off"; ic = "cloud-off"; texte = "Aucune (démo)"; }
  // L'indicateur n'est plus qu'à un endroit : Réglages → Compte
  document.querySelectorAll(".synchro").forEach(el => {
    el.className = "synchro valeur " + etatSynchro;
    el.querySelector("use").setAttribute("href", PLANCHE + ic);
    el.querySelector(".synchro-texte").textContent = texte;
  });
}
window.addEventListener("online", () => majSynchro());
window.addEventListener("offline", () => majSynchro());

// ---------- 3. Navigation ----------
// Chaque écran a son adresse (#prep, #liste=..., #reglages, #contenants) : ainsi le bouton
// « retour » du téléphone ramène à l'écran précédent, comme dans une vraie appli.

let ecranActuel = "";
let aNavigue = false; // a-t-on changé d'écran depuis l'ouverture ?

function aller(adresse) { aNavigue = true; location.hash = adresse; }
// Retour : on recule dans l'historique ; si l'appli a été ouverte directement sur cet écran
// (pas d'historique), on va à l'écran « parent » (l'accueil, ou Réglages pour Mes contenants).
function retour(parent = "") { if (aNavigue) history.back(); else location.replace("#" + parent); }

function montrer(nom) {
  document.querySelectorAll(".ecran").forEach(e => { e.hidden = e.id !== "ecran-" + nom; });
  if (ecranActuel !== nom) {
    window.scrollTo(0, 0);
    // Petite transition : le nouvel écran glisse depuis la droite
    // (depuis la gauche quand on revient à l'accueil, comme un « retour »)
    const e = $("ecran-" + nom);
    if (ecranActuel) {
      e.classList.remove("entre-droite", "entre-gauche");
      void e.offsetWidth; // force le navigateur à relancer l'animation
      e.classList.add(nom === "accueil" ? "entre-gauche" : "entre-droite");
    }
  }
  ecranActuel = nom;
}

function router() {
  if (!MODE_DEMO && !charge) return; // pas encore connecté, ou données pas encore arrivées
  majBoutonsRanger();
  const h = location.hash.slice(1);
  if (h === "prep") { afficherChecklist(); montrer("checklist"); }
  else if (h.startsWith("liste=")) {
    const l = trouverListe(h.slice(6));
    if (!l) { location.replace("#"); return; }
    afficherEditionListe(l); montrer("liste");
  }
  else if (h === "reglages") { afficherReglages(); montrer("reglages"); }
  else if (h === "contenants") { afficherReglages(); montrer("contenants"); }
  else { afficherAccueil(); montrer("accueil"); }
}
// En changeant d'écran, on referme une éventuelle grille d'icônes
window.addEventListener("hashchange", () => {
  grilleOuverte = null;
  choixNouvelleOuvert = false;
  modeRanger = false;
  $("suggestions-ponctuel").innerHTML = "";
  // Les fenêtres se ferment aussi (ex. bouton retour du téléphone)
  fermerFenetreObjet();
  if (!$("fenetre-facultatifs").hidden) { $("fenetre-facultatifs").hidden = true; GardeFiche.fermer(jetonFac); }
  $("form-ponctuel").hidden = true;
  $("btn-ajout-ponctuel").classList.remove("ouvert");
  const quitteCheck = ecranActuel === "checklist" && location.hash !== "#prep";
  router();
  if (quitteCheck) finDeCheck();
});
// Réglage « Fin de check » : en quittant un check où tout est pris
function finDeCheck() {
  const mode = lireReglage("finCheck");
  const objets = fusionner();
  if (mode === "main" || !objets.length || !objets.every(o => etat.coches.includes(o.cle))) return;
  const remettre = () => { etat.coches = []; etat.ponctuel = ponctuelVide(); };
  if (mode === "auto") supprimerAvecAnnulation("Check terminé : tout décoché", remettre);
  else afficherToast("Check terminé. Tout décocher ?", () => { remettre(); sauver(); router(); toutDecoche(); }, "Décocher");
}

// ---------- 4. Affichage ----------

// Fabrique une icône : <svg><use href="icones/tabler.svg#nom"></svg>
function icone(nom, classe = "") {
  return `<svg class="ic ${classe}"><use href="${PLANCHE}${nom}"></use></svg>`;
}
// Case à cocher carrée (la coche n'apparaît que si la ligne a la classe « coche »)
const caseACocher = () => `<span class="case">${icone("check")}</span>`;
// Poignée (les petits points) : on l'attrape pour faire glisser la ligne
const poignee = () => `<span class="poignee" aria-label="Déplacer">${icone("grip-vertical")}</span>`;
// Mode « ranger / modifier » : poignées (et, sur l'accueil et la checklist, crayons, croix,
// boutons d'ajout) n'apparaissent que quand on l'active (bouton du bandeau).
// Il se désactive tout seul quand on change d'écran.
// Accueil et checklist : bouton « modifier » (crayon + plus) ; ailleurs : « ranger » (flèches).
let modeRanger = false;
function majBoutonsRanger() {
  document.querySelectorAll("[data-ranger]").forEach(b => {
    b.classList.toggle("actif", modeRanger);
    b.innerHTML = modeRanger ? "OK" : icone(b.dataset.ranger === "modifier" ? "pencil-plus" : "arrows-sort");
  });
}
// Menu « Partir de zéro / Copier une liste » ouvert ou non sur l'accueil
let choixNouvelleOuvert = false;
// Protège le texte tapé par l'utilisateur avant de l'afficher (évite qu'un « < » casse la page)
function echapper(t) {
  return String(t).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// Grille de choix d'icône. Une seule ouverte à la fois ; « grilleOuverte » dit pour qui :
// "liste" (la liste en cours), "objet:ID" ou "sac:ID" (« sac:poches » pour les poches).
let grilleOuverte = null;
function grilleIcones(choisie) {
  return `<div class="grille-icones">${ICONES_CHOIX.map(n =>
    `<button type="button" data-icone-choix="${n}" class="${n === choisie ? "choisie" : ""}" aria-label="${n}">${icone(n)}</button>`
  ).join("")}</div>`;
}

// Range des objets par contenant, dans l'ordre : Poches, puis les sacs, puis « Sans sac »,
// et enfin « Spécial Météo » pour les objets marqués d'une météo.
// avecMeteoVide : garder le cadre Spécial Météo même vide (écran Modifier, pour y glisser des objets)
function grouperParContenant(objets, avecMeteoVide = false) {
  const ids = contenants().map(c => c.id);
  const normaux = objets.filter(o => !o.meteo);
  const groupes = [...contenants(), SANS_SAC].map(c => ({
    ...c, objets: normaux.filter(o => c.id === "?" ? !ids.includes(o.sac) : o.sac === c.id)
  })).filter(g => g.objets.length);
  const meteo = objets.filter(o => o.meteo);
  if (meteo.length || avecMeteoVide) {
    // Dans le cadre météo, on range par météo (pluie, puis froid...), dans l'ordre des METEOS
    const rang = o => METEOS.findIndex(m => m.id === o.meteo);
    groupes.push({ ...SPECIAL_METEO, objets: meteo.map((o, i) => [o, i]).sort((a, b) => rang(a[0]) - rang(b[0]) || a[1] - b[1]).map(x => x[0]) });
  }
  return groupes;
}

// Bandeau coloré d'un contenant, avec un compteur à droite.
// « tampon » : le contenant vient d'être terminé, un mini tampon rond (ma signature) s'abat dessus.
function bandeau(g, compteur, tampon = false) {
  return `<h2 class="titre-section coul-${g.couleur}" data-sac="${g.id}">${icone(iconeContenant(g))}<span class="nom">${echapper(g.nom)}</span>${tampon ? `<span class="tampon"><i></i></span>` : ""}<span>${compteur}</span></h2>`;
}

// --- Écran 1 : accueil ---
function afficherAccueil() {
  // Accueil épuré : case + icône + nom. En mode « ranger » : poignée + icône + nom + crayon.
  $("liste-listes").innerHTML = etat.listes.length ? etat.listes.map(l => {
    const choisie = etat.selection.includes(l.id);
    return modeRanger
      ? `<li class="ligne" data-choisir="${l.id}">
          ${poignee()}${icone(iconeListe(l))}
          <span class="nom">${echapper(l.nom)}</span>
          <button class="btn-icone" data-modifier="${l.id}" aria-label="Modifier ${echapper(l.nom)}">${icone("pencil")}</button>
        </li>`
      : `<li class="ligne ligne-cliquable ${choisie ? "coche" : ""}" data-choisir="${l.id}">
          ${caseACocher()}${icone(iconeListe(l))}
          <span class="nom">${echapper(l.nom)}</span>
        </li>`;
  }).join("") : `<li class="vide">Crée ta première liste, par exemple « Travail » ou « Piscine ».</li>`;

  // Petit menu sous « Nouvelle liste » : partir de zéro, ou copier une liste existante
  // « Nouvelle liste » n'apparaît qu'en mode modifier
  $("btn-nouvelle-liste").hidden = !modeRanger;
  $("choix-nouvelle").innerHTML = choixNouvelleOuvert && modeRanger
    ? `<button class="ligne-ajout" data-nouvelle="vide">${icone("plus")}Partir de zéro</button>` +
      etat.listes.map(l => `<button class="ligne-ajout" data-nouvelle="${l.id}">${icone("copy")}Copier « ${echapper(l.nom)} »</button>`).join("")
    : "";
  $("btn-nouvelle-liste").classList.toggle("ouvert", choixNouvelleOuvert);

  const n = etat.selection.filter(id => etat.listes.some(l => l.id === id)).length;
  $("nb-endroits").textContent = n ? String(n) : "";
  const nm = meteosActives().length;
  const btn = $("btn-preparer");
  btn.disabled = n === 0;
  btn.innerHTML = n === 0 ? "Coche où tu vas" : `Préparer <span>[${n}${nm ? ` + ${nm} météo` : ""}]</span>${icone("arrow-right")}`;

  afficherCadreMeteo();
  // Cadre « Toujours proposés » : ses objets reviennent dans « Tu prends aussi ? » à chaque sortie.
  // Le crayon (mode modifier) ouvre la liste pour la changer.
  const t = etat.toujours.objets;
  $("cadre-toujours").innerHTML = `<h2 class="titre-section coul-gris">${icone("refresh")}<span class="nom">Toujours proposés</span>
      ${modeRanger ? `<button class="btn-icone" data-modifier="toujours" aria-label="Modifier Toujours proposés">${icone("pencil")}</button>` : `<span>${t.length}</span>`}</h2>
    <p class="aide-cadre">${t.length ? t.map(o => echapper(o.nom)).join(" · ") : "Objets proposés à chaque sortie (batterie externe, livre…). Crayon + pour en ajouter."}</p>`;
}

// Cadre Météo de l'accueil : grande icône + température, et les pastilles à cocher.
// Les pastilles sont pré-cochées par la météo auto ; les toucher = je corrige à la main.
function afficherCadreMeteo() {
  const m = etat.meteo;
  const actives = meteosActives();
  const auto = !(m.jour === aujourdhui() && m.choix);
  const d = meteoDonnees && meteoDonnees.jour === aujourdhui() ? meteoDonnees : null;
  let corps;
  if (!m.ville) corps = `<button class="lien-cadre" data-aller="reglages">Choisis ta ville dans Réglages pour la météo auto</button>`;
  else if (d) corps = `${icone(iconeTemps(d), "ic-meteo")}<div><div class="temp">${d.actuelle}°</div>
      <div class="temp-detail">min ${d.min}° · max ${d.max}°<br>pluie ${d.pluie} %${d.rafales >= 30 ? ` · vent ${d.rafales} km/h` : ""}</div></div>`;
  else corps = `<span class="temp-detail">${meteoEtat === "chargement" ? "Météo en cours de chargement…" : "Météo indisponible : coche à la main."}</span>`;
  // « Neige » n'apparaît que s'il neige (auto) ou si je l'ai cochée : 4 pastilles d'habitude
  const montrees = METEOS.filter(x => x.id !== "neige" || actives.includes("neige"));
  $("cadre-meteo").innerHTML = `<h2 class="titre-section coul-turquoise">${icone("sun")}<span class="nom">Météo</span>
      <span class="detail-bandeau">${m.ville ? echapper(m.ville.nom) + (auto ? " · auto" : " · à la main") : ""}</span></h2>
    <div class="meteo-corps"><div class="meteo-carte">${corps}</div>
      <div class="pastilles-meteo">${montrees.map(x =>
        `<button class="pastille-meteo ${actives.includes(x.id) ? "active" : ""}" data-meteo="${x.id}" aria-pressed="${actives.includes(x.id)}">${icone(x.icone)}${x.nom}</button>`).join("")}</div></div>`;
}

// Va chercher la météo du jour (au démarrage, et quand on revient sur l'appli)
async function majMeteo() {
  const ville = etat.meteo.ville;
  if (!ville) { meteoDonnees = null; return; }
  if (meteoDonnees && meteoDonnees.villeCle === ville.lat + "," + ville.lon && meteoDonnees.jour === aujourdhui() && Date.now() - meteoDonnees.recu < 60 * 60 * 1000) return;
  meteoEtat = "chargement";
  if (ecranActuel === "accueil") afficherCadreMeteo();
  try {
    meteoDonnees = { ...(await chargerMeteo(ville)), villeCle: ville.lat + "," + ville.lon, recu: Date.now() };
    meteoEtat = "";
  } catch (e) {
    meteoEtat = "erreur";
  }
  router();
}

// --- Écran 2 : checklist fusionnée ---
// Rassemble les objets des listes cochées. Si un objet est dans plusieurs listes,
// il n'apparaît qu'une fois : son contenant et son icône viennent de la première
// liste cochée, et on garde la plus grande quantité.
// Ensuite on applique les changements « juste pour cette sortie » : on enlève les
// objets retirés, et on ajoute les objets en plus (marqués « ponctuel »).
// Objets météo : seulement si leur météo est cochée. Objets facultatifs : seulement si
// je les ai pris dans la fenêtre « Tu prends aussi ? ».
function fusionner() {
  const parCle = new Map();
  const meteos = meteosActives();
  const pris = etat.ponctuel.facultatifs;
  const sources = [...etat.selection.map(id => etat.listes.find(x => x.id === id)).filter(Boolean), listeToujours()];
  for (const l of sources) {
    for (const o of l.objets) {
      const k = cle(o.nom);
      if (o.meteo && !meteos.includes(o.meteo)) continue;
      if ((o.facultatif || l.special) && !pris.includes(k)) continue;
      const deja = parCle.get(k);
      if (deja) deja.qte = Math.max(deja.qte || 1, o.qte || 1);
      else parCle.set(k, { cle: k, nom: o.nom, qte: o.qte || 1, sac: o.sac, icone: iconeObjet(o), meteo: o.meteo || "" });
    }
  }
  etat.ponctuel.retraits.forEach(k => parCle.delete(k));
  etat.ponctuel.ajouts.forEach(o => {
    const k = cle(o.nom);
    if (!parCle.has(k)) parCle.set(k, { cle: k, nom: o.nom, qte: o.qte || 1, sac: o.sac, icone: iconeObjet(o), ponctuel: true });
  });
  // Rangement fait en mode « ranger » pour cette sortie : changement de sac, puis ordre
  etat.ponctuel.deplaces.forEach(d => { const o = parCle.get(d.cle); if (o) o.sac = d.sac; });
  const rang = k => { const i = etat.ponctuel.ordre.indexOf(k); return i < 0 ? Infinity : i; };
  return [...parCle.values()].sort((a, b) => rang(a.cle) - rang(b.cle));
}

// Les facultatifs à proposer dans « Tu prends aussi ? » : ceux des listes cochées
// (si leur météo est cochée) et ceux de « Toujours proposés », sans doublon, et sans
// ceux qui sont de toute façon déjà à prendre (présents sans « facultatif » ailleurs).
// « source » = d'où il vient (nom de la liste, de la météo, ou « Général »).
function candidatsFacultatifs() {
  const meteos = meteosActives();
  const listes = etat.selection.map(id => etat.listes.find(x => x.id === id)).filter(Boolean);
  const obligatoires = new Set();
  listes.forEach(l => l.objets.forEach(o => {
    if (!o.facultatif && (!o.meteo || meteos.includes(o.meteo))) obligatoires.add(cle(o.nom));
  }));
  const res = new Map();
  [...listes, listeToujours()].forEach(l => l.objets.forEach(o => {
    const k = cle(o.nom);
    if (!(o.facultatif || l.special) || (o.meteo && !meteos.includes(o.meteo))) return;
    if (obligatoires.has(k) || res.has(k)) return;
    res.set(k, { cle: k, nom: o.nom, icone: iconeObjet(o), source: l.special ? "Général" : o.meteo ? nomMeteo(o.meteo) : l.nom });
  }));
  return [...res.values()];
}

function afficherChecklist() {
  const listes = etat.selection.map(id => etat.listes.find(l => l.id === id)).filter(Boolean);
  // Pastilles : les listes cochées, puis les météos cochées (en bleu)
  $("pastilles").innerHTML = listes.map(l => `<span class="pastille">${icone(iconeListe(l))}${echapper(l.nom)}</span>`).join("")
    + METEOS.map(m => m.id).filter(id => meteosActives().includes(id)).map(id => `<span class="pastille pastille-meteo-mini">${icone(METEOS.find(m => m.id === id).icone)}${nomMeteo(id)}</span>`).join("");
  // Mode modifier : bouton pour rouvrir « Tu prends aussi ? » (s'il y a des facultatifs)
  const nbFac = candidatsFacultatifs().length;
  $("btn-facultatifs").hidden = !modeRanger || !nbFac;
  $("btn-facultatifs").querySelector("span").textContent = `Facultatifs (${etat.ponctuel.facultatifs.length}/${nbFac})`;

  const objets = fusionner();
  const estPris = o => etat.coches.includes(o.cle);
  const pris = objets.filter(estPris).length;
  const texteCompteur = `${pris}/${objets.length}`;
  if ($("compteur").textContent && $("compteur").textContent !== texteCompteur) {
    // Le compteur « saute » un instant quand il change
    $("compteur").classList.remove("saute"); void $("compteur").offsetWidth; $("compteur").classList.add("saute");
  }
  $("compteur").textContent = texteCompteur;
  $("progression").style.width = objets.length ? `${Math.round(pris / objets.length * 100)}%` : "0";

  // « Ajouter pour cette sortie » n'apparaît qu'en mode modifier
  $("btn-ajout-ponctuel").hidden = !modeRanger;
  // En mode modifier : « Tout décocher » disparaît, et le choix de l'affichage apparaît
  $("pied-checklist").hidden = modeRanger;
  $("barre-affichage").hidden = !modeRanger;
  majBoutonsAffichage();
  // Affichage choisi (sur cet appareil) : liste continue, cadres, ou 2 colonnes
  $("checklist").className = "aff-" + lireReglage("affichage");
  // Le nom est dans un <span class="txt"> : c'est lui qu'on « barre » (trait animé)
  // Dans « Spécial Météo », une petite étiquette rappelle où ranger l'objet (son vrai contenant)
  const nomEtQte = o => `<span class="nom"><span class="txt">${echapper(o.nom)}</span>${o.qte > 1 ? ` <span class="qte">×${o.qte}</span>` : ""}</span>`
    + (o.meteo ? `<span class="etiquette-ou">${echapper(nomContenant(o.sac))}</span>` : "");
  // Chaque contenant est rangé dans sa « boîte » (bandeau + objets) : selon l'affichage,
  // la boîte est invisible (liste continue) ou devient un cadre séparé
  // Contenant dont tout est coché : classe « fini » (bandeau pâli, cadre grisé)
  // Réglage « Cacher les cochés » (mode normal) : un contenant tout coché disparaît aussi
  const cacher = !modeRanger && lireReglage("cacherCoches");
  // Classe d'animation de la ligne qui vient de changer (cochée, décochée, ajoutée)
  const anim = o => animLigne && animLigne.cle === o.cle ? "vient-" + animLigne.type : "";
  $("checklist").innerHTML = grouperParContenant(objets).map(g => cacher && g.objets.every(estPris) ? "" :
    `<div class="boite ${!modeRanger && g.objets.every(estPris) ? "fini" : ""}">` +
    bandeau(g, `${g.objets.filter(estPris).length}/${g.objets.length}`, g.id === boiteVientFinie) +
    g.objets.filter(o => !cacher || !estPris(o)).map(o => modeRanger
      // Mode modifier : poignée pour glisser, étiquette « Cette fois », croix pour retirer.
      // Pas de case (on ne coche pas par erreur en modifiant).
      ? `<div class="objet objet-ranger ${anim(o)}" data-cle="${echapper(o.cle)}">${poignee()}${icone(o.icone)}${nomEtQte(o)}
          ${o.ponctuel ? `<span class="etiquette-ponctuel">Cette fois</span>` : ""}
          <button class="btn-icone retirer" data-retirer="${echapper(o.cle)}" aria-label="Retirer pour cette sortie">${icone("x")}</button>
        </div>`
      // Mode normal : juste cocher
      : `<div class="objet ${estPris(o) ? "coche" : ""} ${anim(o)}">
          <button class="cocher" data-cocher="${echapper(o.cle)}">${caseACocher()}${icone(o.icone)}${nomEtQte(o)}</button>
        </div>`).join("") +
    `</div>`
  ).join("")
    + (objets.length === 0 ? `<p class="vide">Rien à prendre pour l'instant. Touche le crayon + en haut pour ajouter un objet.</p>` : "")
    + (objets.length > 0 && pris === objets.length ? `<p class="bravo">Tout est prêt — bonne route</p>` : "");
  // Les animations ne se jouent qu'une fois
  animLigne = null;
  boiteVientFinie = null;
}
// Ligne qui vient de changer : { cle, type } avec type = "coche", "decoche" ou "ajout".
// Seule cette ligne joue son animation au prochain affichage.
// (« coche » existe depuis la v1.1 ; « decoche » et « ajout » seulement en animations complètes)
let animLigne = null;
// Contenant qu'on vient de terminer : un mini tampon rond s'abat sur son bandeau
let boiteVientFinie = null;

// --- Écran 3 : modifier une liste ---
let listeEnCours = null;

function optionsContenants(choisi) {
  const opts = contenants().map(c => `<option value="${c.id}" ${c.id === choisi ? "selected" : ""}>${echapper(c.nom)}</option>`);
  // Objet dont le sac a été supprimé : on l'indique au lieu de le changer en douce
  if (choisi && !contenants().some(c => c.id === choisi)) opts.push(`<option value="${echapper(choisi)}" selected>Sans sac</option>`);
  return opts.join("");
}

function afficherEditionListe(l) {
  listeEnCours = l;
  // « Toujours proposés » : nom fixe, pas d'icône ni de suppression de la liste
  $("nom-liste").disabled = !!l.special;
  $("btn-suppr-liste").hidden = !!l.special;
  $("icone-liste").hidden = !!l.special;
  // Ne pas réécrire le nom pendant que je suis en train de le taper
  if (document.activeElement !== $("nom-liste")) $("nom-liste").value = l.nom;
  const bouton = $("icone-liste");
  bouton.dataset.ouvrir = "liste";
  bouton.innerHTML = icone(iconeListe(l));
  bouton.classList.toggle("ouvert", grilleOuverte === "liste");
  $("grille-liste").innerHTML = grilleOuverte === "liste" ? grilleIcones(iconeListe(l)) : "";

  // Une ligne : poignée, icône, nom (+ quantité), étiquettes, croix. Toucher la ligne = la modifier.
  const ligne = o => `<div class="objet objet-ranger objet-liste" data-objet="${o.id}">${poignee()}${icone(iconeObjet(o))}
      <span class="nom"><span class="txt">${echapper(o.nom)}</span>${o.qte > 1 ? ` <span class="qte">×${o.qte}</span>` : ""}</span>
      ${o.facultatif && !l.special ? `<span class="etiquette-ponctuel">Facultatif</span>` : ""}
      ${o.meteo ? `<span class="etiquette-ou">${echapper(nomContenant(o.sac))}</span>` : ""}
      <button class="btn-icone retirer" data-suppr-objet="${o.id}" aria-label="Supprimer">${icone("x")}</button>
    </div>`;
  // Dans « Spécial Météo », un petit sous-titre par météo (« Si pluie »...) ; on peut y glisser des objets
  const lignesMeteo = objets => METEOS.map(m => {
    const lesquels = objets.filter(o => o.meteo === m.id);
    return `<div class="sous-meteo" data-meteo-sous="${m.id}">${icone(m.icone)}Si ${m.nom.toLowerCase()}</div>` + lesquels.map(ligne).join("");
  }).join("");
  $("objets-liste").innerHTML = grouperParContenant(l.objets, !l.special).map(g =>
    `<div class="boite">${bandeau(g, String(g.objets.length))}${g.id === "meteo" ? lignesMeteo(g.objets) : g.objets.map(ligne).join("")}</div>`
  ).join("") || `<p class="vide">Liste vide. Ajoute ton premier objet en bas.</p>`;
}

// --- Fenêtre « Modifier l'objet » (aussi pour ajouter un objet) ---
// « brouillon » = l'objet en cours de modification ; rien n'est enregistré avant « OK ».
let fenetreObjet = null; // { liste, id (null = nouvel objet), brouillon, grille }
function ouvrirFenetreObjet(l, o) {
  fenetreObjet = {
    liste: l, id: o ? o.id : null, grille: false,
    brouillon: o ? { ...o } : { nom: "", qte: 1, sac: "poches", meteo: "", facultatif: false }
  };
  $("fo-nom").value = fenetreObjet.brouillon.nom;
  afficherFenetreObjet();
  $("fenetre-objet").hidden = false;
  fenetreObjet.photo = photoObjet();
  fenetreObjet.jeton = GardeFiche.ouvrir(quitterFenetreObjet);
  if (!o) setTimeout(() => $("fo-nom").focus(), 50);
}
const photoObjet = () => GardeFiche.photo($("form-fenetre-objet"), fenetreObjet.brouillon);
// Retour / fond touché : on demande si quelque chose a changé
function quitterFenetreObjet() {
  if (!fenetreObjet) return true;
  return GardeFiche.quitter(photoObjet() !== fenetreObjet.photo,
    () => $("form-fenetre-objet").requestSubmit(), fermerFenetreObjet);
}
function afficherFenetreObjet() {
  const f = fenetreObjet;
  const b = f.brouillon;
  $("titre-objet").querySelector(".nom").textContent = f.id ? "Modifier l'objet" : "Nouvel objet";
  $("fo-qte").textContent = String(b.qte || 1);
  $("fo-sac").innerHTML = contenants().map(c =>
    `<button type="button" data-fo-sac="${c.id}" aria-pressed="${b.sac === c.id}">${echapper(c.nom)}</button>`).join("");
  $("fo-meteo").innerHTML = [{ id: "", nom: "Toujours" }, ...METEOS].map(m =>
    `<button type="button" data-fo-meteo="${m.id}" aria-pressed="${(b.meteo || "") === m.id}">${m.nom}</button>`).join("");
  // Dans « Toujours proposés », tout est facultatif : pas besoin de la question
  $("ligne-fo-facultatif").hidden = !!f.liste.special;
  document.querySelectorAll("[data-fac]").forEach(x => x.setAttribute("aria-pressed", (x.dataset.fac === "oui") === !!b.facultatif));
  $("fo-icone").innerHTML = icone(iconeObjet({ ...b, nom: $("fo-nom").value || b.nom }));
  $("fo-icone").classList.toggle("ouvert", f.grille);
  $("fo-grille").innerHTML = f.grille ? grilleIcones(b.icone).replace(/data-icone-choix/g, "data-fo-icone") : "";
  $("fo-supprimer").hidden = !f.id;
  afficherSuggestionsObjet();
}
function fermerFenetreObjet() {
  $("fenetre-objet").hidden = true;
  $("fo-suggestions").innerHTML = "";
  if (fenetreObjet) GardeFiche.fermer(fenetreObjet.jeton);
  fenetreObjet = null;
}
// Suggestions sous le nom : objets de mes autres listes (pas ceux déjà dans celle-ci)
let suggestionsObjet = [];
function afficherSuggestionsObjet() {
  const f = fenetreObjet;
  if (!f) return;
  const deja = new Set(f.liste.objets.filter(o => o.id !== f.id).map(o => cle(o.nom)));
  suggestionsObjet = f.id ? [] : suggestions($("fo-nom").value, deja);
  $("fo-suggestions").innerHTML = htmlSuggestions(suggestionsObjet);
}
$("fo-nom").addEventListener("input", () => {
  // L'icône devinée suit le nom tapé (si je n'en ai pas choisi une)
  if (fenetreObjet) $("fo-icone").innerHTML = icone(iconeObjet({ ...fenetreObjet.brouillon, nom: $("fo-nom").value }));
  afficherSuggestionsObjet();
});
$("form-fenetre-objet").addEventListener("click", e => {
  const f = fenetreObjet;
  if (!f) return;
  const b = f.brouillon;
  const t = e.target.closest("button");
  if (!t) return;
  if (t.dataset.qte) b.qte = Math.min(99, Math.max(1, (b.qte || 1) + +t.dataset.qte));
  else if (t.dataset.foSac) b.sac = t.dataset.foSac;
  else if (t.dataset.foMeteo !== undefined) b.meteo = t.dataset.foMeteo;
  else if (t.dataset.fac) b.facultatif = t.dataset.fac === "oui";
  else if (t.id === "fo-icone") f.grille = !f.grille;
  else if (t.dataset.foIcone) { b.icone = t.dataset.foIcone; f.grille = false; }
  else if (t.dataset.suggestion !== undefined) {
    // Suggestion choisie : on reprend son nom, son contenant, son icône et sa quantité
    const m = suggestionsObjet[+t.dataset.suggestion];
    if (!m) return;
    $("fo-nom").value = m.nom;
    if (contenants().some(c => c.id === m.sac)) b.sac = m.sac;
    if (m.icone) b.icone = m.icone;
    if (m.qte > 1) b.qte = m.qte;
    if (m.meteo) b.meteo = m.meteo;
  }
  else if (t.id === "fo-supprimer") {
    const l = f.liste, id = f.id, nom = b.nom;
    fermerFenetreObjet();
    supprimerAvecAnnulation(`« ${nom} » supprimé`, () => { l.objets.splice(l.objets.findIndex(x => x.id === id), 1); });
    return;
  }
  else return;
  afficherFenetreObjet();
});
$("form-fenetre-objet").addEventListener("submit", e => {
  e.preventDefault();
  const f = fenetreObjet;
  if (!f) return;
  const nom = $("fo-nom").value.trim();
  if (!nom) return;
  if (f.liste.objets.some(o => o.id !== f.id && cle(o.nom) === cle(nom))) {
    afficherToast(`« ${nom} » est déjà dans cette liste`, null);
    return;
  }
  // On n'enregistre que les champs utiles (pas de météo vide, pas de « facultatif : non »)
  const b = f.brouillon;
  const objet = { id: f.id || nouvelId(), nom, qte: b.qte > 1 ? b.qte : 1, sac: b.sac };
  if (b.icone) objet.icone = b.icone;
  if (b.meteo) objet.meteo = b.meteo;
  if (b.facultatif && !f.liste.special) objet.facultatif = true;
  const i = f.liste.objets.findIndex(o => o.id === f.id);
  if (i >= 0) f.liste.objets[i] = objet; else { f.liste.objets.push(objet); ajoute(); }
  fermerFenetreObjet();
  sauver();
  router();
});

// --- Écran 4 : réglages ---
function afficherReglages() {
  // Météo : ville et seuils (synchronisés entre téléphone et PC)
  const v = etat.meteo.ville;
  $("ville-actuelle").textContent = v ? v.nom + (v.detail ? " (" + v.detail + ")" : "") : "aucune";
  ["pluie", "froid", "chaud", "vent"].forEach(k => { if (document.activeElement !== $("seuil-" + k)) $("seuil-" + k).value = etat.meteo.seuils[k]; });
  // Pas de redessin pendant une saisie dans Réglages : la case perdrait le clavier
  if (!$("reglages-communs").contains(document.activeElement)) dessinerReglages();
  $("liste-sacs").innerHTML = contenants().map((c, i) => {
    const ouvert = grilleOuverte === "sac:" + c.id;
    const estPoches = c.id === "poches";
    const commandes = estPoches
      ? `<span class="nom">Poches</span><span class="nb">FIXE</span>`
      : `<input class="s-nom" value="${echapper(c.nom)}" aria-label="Nom du sac">
         <button class="btn-icone" data-suppr-sac="${c.id}" aria-label="Supprimer">${icone("trash")}</button>`;
    // Poches ne se déplace pas : à la place de la poignée, un espace vide de même largeur
    return `<div class="contenant" data-sac="${c.id}">
      <div class="ligne">
        ${!modeRanger ? "" : estPoches ? `<span class="poignee vide-poignee"></span>` : poignee()}
        <button type="button" class="choix-icone ${ouvert ? "ouvert" : ""}" data-ouvrir="sac:${c.id}" aria-label="Changer l'icône">${icone(iconeContenant(c))}</button>
        ${commandes}
      </div>
      <div class="nuancier">${COULEURS.map(k =>
        `<button type="button" class="coul-${k} ${k === c.couleur ? "choisie" : ""}" data-couleur="${k}" aria-label="Couleur ${k}"></button>`).join("")}</div>
      ${ouvert ? grilleIcones(iconeContenant(c)) : ""}
    </div>`;
  }).join("");
}

// ---------- 5. Actions ----------

// Message en bas de l'écran pendant 5 secondes, avec un bouton « Annuler » optionnel
let minuteurToast = null;
let actionAnnuler = null;
function afficherToast(texte, annuler, libelle = "Annuler") {
  $("toast-texte").textContent = texte;
  $("toast-annuler").textContent = libelle;
  $("toast-annuler").hidden = !annuler;
  actionAnnuler = annuler;
  $("toast").hidden = false;
  clearTimeout(minuteurToast);
  minuteurToast = setTimeout(() => { $("toast").hidden = true; actionAnnuler = null; }, 5000);
}
$("toast-annuler").addEventListener("click", () => {
  if (actionAnnuler) actionAnnuler();
  $("toast").hidden = true;
});

// Supprime quelque chose en gardant une photo de l'état d'avant,
// pour pouvoir tout remettre si j'appuie sur « Annuler ».
function supprimerAvecAnnulation(texte, action) {
  const avant = structuredClone(etat);
  action();
  sauver();
  router();
  afficherToast(texte, () => { etat = avant; sauver(); router(); });
}

// Première couleur pas encore prise par un contenant (pour un nouveau sac)
const couleurLibre = () => COULEURS.find(k => !contenants().some(c => c.couleur === k)) || "gris";

// Boutons « Retour » et « Réglages »
document.querySelectorAll("[data-aller]").forEach(b => b.addEventListener("click", () => {
  if (b.dataset.aller === "accueil") retour(b.dataset.parent); else aller(b.dataset.aller);
}));

$("btn-connexion").addEventListener("click", seConnecter);
// Réglages : écran dessiné par reglages-communs.js (même ordre et mêmes lignes dans toutes les applis).
// Le look reste celui de Stuff to go : on lui donne nos classes.
const ic = nom => `<svg class="ic"><use href="${PLANCHE}${nom}"></use></svg>`;
const ICONES_REGLAGES = { theme: "palette", notes: "notebook", exporter: "download", importer: "upload",
  deconnexion: "logout", nouveautes: "news", reinit: "refresh", chevron: null };
ReglagesCommuns.init({
  appli: NOM_APPLI, nom: "Stuff to go", version: VERSION, noteAppareil: "CET APPAREIL",
  classes: { titre: "section", ligne: "ligne-choix", nom: "nom", valeur: "valeur", segments: "segments",
    inter: "interrupteur", bascule: "bascule", boutons: "boutons", bouton: "btn",
    panneau: "panneau-plein", tete: "barre coul-gris", teteTitre: "titre", retour: "btn-icone" },
  icone: nom => {
    if (nom === "chevron") return `<svg class="ic fleche-droite"><use href="${PLANCHE}arrow-right"></use></svg>`;
    const n = nom in ICONES_REGLAGES ? ICONES_REGLAGES[nom] : nom;
    return n ? ic(n) : "";
  },
  theme: { lire: () => lireReglage("theme"), changer: v => { changerReglage("theme", v); window.appliquerTheme(v); } },
  // pas ouvert à vide hors ligne : la suite de la frappe remplacerait les vraies notes au retour du réseau
  notes: () => { if (videHorsLigne) sauver(); else NotesIdees.ouvrir(etat.idees, texte => { etat.idees = texte; sauver(); }); },
  excel: { exporter: exporterExcel, importer: () => $("fichier-import").click() },
  compte: {
    info: () => texteCompte,
    synchro: $("bloc-synchro"),
    deconnecter: MODE_DEMO ? null : () => {
      if (confirm("Se déconnecter ? Tes données restent en sécurité dans ton compte.")) signOut(auth).then(() => location.reload());
    }
  },
  reinit: { cles: ["stuff-feeling"] },
  pret: () => MODE_DEMO || !!refDoc,
  apres: () => majSynchro()
});

// Interrupteurs vibration / son : on fait un essai pour qu'on sente/entende le résultat
const interFeeling = (nom, titre, icone) => ({ nom: titre, icone, interrupteur: true,
  lire: () => lireReglage(nom), changer: v => { changerReglage(nom, v); aCoche(true); } });

function dessinerReglages() {
  ReglagesCommuns.dessiner($("reglages-communs"), {
    avant: [
      { titre: "Contenants", lignes: [
        { nom: "Mes contenants", icone: "backpack", valeur: String(contenants().length), ouvrir: () => aller("contenants") }
      ] },
      { titre: "Météo", note: "AUTO", lignes: [{ element: $("bloc-meteo") }] },
      { titre: "Check en cours", lignes: [
        { nom: "Affichage", choix: [["liste", "Liste"], ["cadres", "Cadres"], ["colonnes", "2 col."]],
          lire: () => lireReglage("affichage"), changer: v => changerReglage("affichage", v) },
        { nom: "Cacher les cochés", interrupteur: true, lire: () => lireReglage("cacherCoches"), changer: v => changerReglage("cacherCoches", v) },
        // Quand tout est prêt et qu'on quitte le check : rien (bouton Tout décocher), demander, ou tout décocher seul
        { nom: "Fin de check", choix: [["main", "Manuel"], ["demander", "Demander"], ["auto", "Auto"]],
          lire: () => lireReglage("finCheck"), changer: v => changerReglage("finCheck", v) }
      ] }
    ],
    affichage: [
      { nom: "Animations", choix: [["completes", "Complètes"], ["simples", "Simples"]],
        lire: () => lireReglage("animations"), changer: v => { changerReglage("animations", v); appliquerAnimations(); } },
      peutVibrer ? interFeeling("vibration", "Vibration", "device-mobile-vibration") : null,
      interFeeling("son", "Son", "volume")
    ]
  });
}

// Choix de l'affichage de « Check en cours » : boutons de la barre du mode modifier
function majBoutonsAffichage() {
  document.querySelectorAll("[data-affichage]").forEach(b => b.setAttribute("aria-pressed", b.dataset.affichage === lireReglage("affichage")));
}
document.addEventListener("click", e => {
  const b = e.target.closest("[data-affichage]");
  if (!b) return;
  changerReglage("affichage", b.dataset.affichage);
  router(); // réaffiche l'écran en cours avec le nouvel affichage
});
// Animations complètes / simples : l'attribut data-anim sur la page sert au CSS
function appliquerAnimations() { document.documentElement.dataset.anim = lireReglage("animations"); }
appliquerAnimations();

// --- Choix d'icône (valable sur tous les écrans) ---
document.addEventListener("click", e => {
  const ouvrir = e.target.closest("[data-ouvrir]");
  if (ouvrir) {
    // Toucher l'icône ouvre la grille ; la toucher à nouveau la referme
    grilleOuverte = grilleOuverte === ouvrir.dataset.ouvrir ? null : ouvrir.dataset.ouvrir;
    router();
    return;
  }
  const choix = e.target.closest("[data-icone-choix]");
  if (!choix || !grilleOuverte) return;
  const nom = choix.dataset.iconeChoix;
  const [type, id] = grilleOuverte.split(":");
  if (type === "liste" && listeEnCours) listeEnCours.icone = nom;
  if (type === "objet" && listeEnCours) {
    const o = listeEnCours.objets.find(x => x.id === id);
    if (o) o.icone = nom;
  }
  if (type === "sac") {
    if (id === "poches") etat.poches.icone = nom;
    else { const s = etat.sacs.find(x => x.id === id); if (s) s.icone = nom; }
  }
  grilleOuverte = null;
  sauver();
  router();
});

// --- Accueil ---
$("liste-listes").addEventListener("click", e => {
  // En mode ranger, toucher une ligne ne la coche pas (seuls la poignée et le crayon servent)
  if (modeRanger && !e.target.closest("[data-modifier]")) return;
  const modif = e.target.closest("[data-modifier]");
  if (modif) { aller("liste=" + modif.dataset.modifier); return; }
  const ligne = e.target.closest("[data-choisir]");
  if (!ligne) return;
  const id = ligne.dataset.choisir;
  // On garde l'ordre dans lequel les listes sont cochées (la première a priorité)
  const coche = !etat.selection.includes(id);
  etat.selection = coche ? [...etat.selection, id] : etat.selection.filter(x => x !== id);
  aCoche(coche); // même tic que dans la checklist
  sauver();
  afficherAccueil();
  // Première liste cochée : le bouton « Préparer » s'allume avec un petit saut
  if (coche && etat.selection.length === 1 && animationsCompletes()) {
    $("btn-preparer").classList.remove("saute"); void $("btn-preparer").offsetWidth; $("btn-preparer").classList.add("saute");
  }
});
$("btn-preparer").addEventListener("click", () => {
  lance();
  aller("prep");
  // S'il y a des facultatifs pas encore proposés pour cette sortie : « Tu prends aussi ? »
  if (candidatsFacultatifs().some(c => !etat.ponctuel.vus.includes(c.cle))) setTimeout(ouvrirFacultatifs, 120);
});
// Pastilles météo de l'accueil : je corrige la météo auto à la main (pour aujourd'hui seulement)
$("cadre-meteo").addEventListener("click", e => {
  if (e.target.closest("[data-aller]")) { aller("reglages"); return; } // « Choisis ta ville »
  const b = e.target.closest("[data-meteo]");
  if (!b) return;
  const actives = meteosActives();
  const id = b.dataset.meteo;
  const coche = !actives.includes(id);
  etat.meteo.choix = coche ? [...actives, id] : actives.filter(x => x !== id);
  etat.meteo.jour = aujourdhui();
  aCoche(coche);
  sauver();
  afficherAccueil();
});
$("cadre-toujours").addEventListener("click", e => {
  const b = e.target.closest("[data-modifier]");
  if (b) aller("liste=toujours");
});
// Crée une liste (vide, ou copie d'une autre) et l'ouvre, nom prêt à être retapé
function creerListe(modele) {
  const l = modele
    ? { ...structuredClone(modele), id: nouvelId(), nom: modele.nom + " (copie)" }
    : { id: nouvelId(), nom: "Nouvelle liste", objets: [] };
  l.objets.forEach(o => { o.id = nouvelId(); }); // chaque objet copié reçoit son propre identifiant
  etat.listes.push(l);
  choixNouvelleOuvert = false;
  sauver();
  aller("liste=" + l.id);
  // Nom pré-sélectionné : il suffit de taper pour le remplacer
  setTimeout(() => { $("nom-liste").focus(); $("nom-liste").select(); }, 50);
}
$("btn-nouvelle-liste").addEventListener("click", () => {
  if (!etat.listes.length) { creerListe(null); return; } // rien à copier : on crée directement
  choixNouvelleOuvert = !choixNouvelleOuvert;
  afficherAccueil();
});
$("choix-nouvelle").addEventListener("click", e => {
  const b = e.target.closest("[data-nouvelle]");
  if (!b) return;
  creerListe(b.dataset.nouvelle === "vide" ? null : etat.listes.find(l => l.id === b.dataset.nouvelle));
});

// --- Checklist ---
$("checklist").addEventListener("click", e => {
  // Croix : retirer l'objet juste pour cette sortie (la liste d'origine ne change pas)
  const r = e.target.closest("[data-retirer]");
  if (r) {
    const k = r.dataset.retirer;
    const o = fusionner().find(x => x.cle === k);
    if (!o) return;
    const retirer = () => supprimerAvecAnnulation(`« ${o.nom} » retiré pour cette sortie`, () => {
      if (o.ponctuel) etat.ponctuel.ajouts = etat.ponctuel.ajouts.filter(x => cle(x.nom) !== k);
      else etat.ponctuel.retraits.push(k);
      etat.coches = etat.coches.filter(x => x !== k);
    });
    // Animations complètes : la ligne part vers la gauche, puis se referme (les autres remontent)
    const ligne = r.closest(".objet");
    if (!animationsCompletes() || !ligne.animate) { retirer(); return; }
    // Filet de sécurité : si l'animation ne se termine pas (appli en arrière-plan...), on retire quand même
    let fait = false;
    const fin = () => { if (!fait) { fait = true; retirer(); } };
    setTimeout(fin, 500);
    ligne.animate([{ transform: "none", opacity: 1 }, { transform: "translateX(-110%)", opacity: 0 }], { duration: 220, easing: "ease-in", fill: "forwards" })
      .onfinish = () => {
        ligne.animate([{ height: ligne.offsetHeight + "px" }, { height: "0px" }], { duration: 140, easing: "ease-out", fill: "forwards" })
          .onfinish = fin;
      };
    return;
  }
  const b = e.target.closest("[data-cocher]");
  if (!b) return;
  const k = b.dataset.cocher;
  const coche = !etat.coches.includes(k);
  etat.coches = coche ? [...etat.coches, k] : etat.coches.filter(x => x !== k);
  if (coche) animLigne = { cle: k, type: "coche" };
  else if (animationsCompletes()) animLigne = { cle: k, type: "decoche" };
  aCoche(coche); // vibration + tic
  // Est-ce que ce coup termine un contenant ? Ou toute la liste ?
  const objets = fusionner();
  const tout = coche && objets.length && objets.every(o => etat.coches.includes(o.cle));
  const objet = objets.find(o => o.cle === k);
  const groupe = objet && grouperParContenant(objets).find(g => g.objets.includes(objet));
  const groupeFini = coche && !tout && groupe && groupe.objets.every(o => etat.coches.includes(o.cle));
  if (groupeFini) { contenantFini(); if (animationsCompletes()) boiteVientFinie = groupe.id; }
  sauver();
  afficherChecklist();
  if (coche && animationsCompletes()) etincelle();
  // Dernier objet coché : bannière « READY TO GO »
  if (tout) toutEstPret(objets.length);
});
// Petit éclat jaune au bout de la barre de progression quand elle avance
function etincelle() {
  const e = document.createElement("span");
  e.className = "etincelle";
  $("progression").appendChild(e);
  setTimeout(() => e.remove(), 600);
}
// « Tout décocher » repart de zéro : coches ET changements « juste pour cette sortie »
$("btn-tout-decocher").addEventListener("click", () => {
  const p = etat.ponctuel;
  if (!etat.coches.length && !p.ajouts.length && !p.retraits.length && !p.ordre.length && !p.deplaces.length && !p.facultatifs.length && !p.vus.length) return;
  toutDecoche(); // vibration longue et douce
  const remettre = () => supprimerAvecAnnulation("Préparation remise à zéro", () => {
    etat.coches = [];
    etat.ponctuel = ponctuelVide();
  });
  // Animations complètes : les cases se vident une par une, de haut en bas, puis on remet à zéro
  const cochees = [...$("checklist").querySelectorAll(".objet.coche")];
  if (!animationsCompletes() || !cochees.length) { remettre(); return; }
  const pas = Math.min(70, 600 / cochees.length); // la cascade dure au plus ~0,6 seconde
  cochees.forEach((l, i) => setTimeout(() => { l.classList.remove("coche", "vient-coche"); l.classList.add("vient-decoche"); }, i * pas));
  setTimeout(remettre, cochees.length * pas + 200);
});

// --- Fenêtre « Tu prends aussi ? » (facultatifs) ---
// Tout est décoché au départ (sauf ce que j'ai déjà pris pour cette sortie).
// Ce que je coche rejoint la checklist d'aujourd'hui, dans son contenant habituel.
let facChoisis = [];
let jetonFac = null;
function ouvrirFacultatifs() {
  const cands = candidatsFacultatifs();
  if (!cands.length) return;
  facChoisis = etat.ponctuel.facultatifs.filter(k => cands.some(c => c.cle === k));
  afficherFacultatifs();
  $("fenetre-facultatifs").hidden = false;
  jetonFac = GardeFiche.ouvrir(() => { fermerFacultatifs(false); return true; });
}
function afficherFacultatifs() {
  const cands = candidatsFacultatifs();
  $("nb-facultatifs").textContent = String(cands.length);
  $("liste-facultatifs").innerHTML = cands.map(c =>
    `<button class="ligne ligne-cliquable ${facChoisis.includes(c.cle) ? "coche" : ""}" data-fac-cle="${echapper(c.cle)}">
      ${caseACocher()}${icone(c.icone)}<span class="nom">${echapper(c.nom)}</span><span class="source">${echapper(c.source)}</span></button>`).join("");
  $("btn-fac-valider").textContent = `Valider [${facChoisis.length}]`;
}
function fermerFacultatifs(valider) {
  const cands = candidatsFacultatifs();
  // On note qu'ils ont été proposés : la fenêtre ne revient pas toute seule pour eux
  etat.ponctuel.vus = [...new Set([...etat.ponctuel.vus, ...cands.map(c => c.cle)])];
  if (valider) {
    etat.ponctuel.facultatifs = facChoisis;
    if (facChoisis.length) ajoute();
  }
  $("fenetre-facultatifs").hidden = true;
  GardeFiche.fermer(jetonFac);
  sauver();
  router();
}
$("liste-facultatifs").addEventListener("click", e => {
  const b = e.target.closest("[data-fac-cle]");
  if (!b) return;
  const k = b.dataset.facCle;
  const coche = !facChoisis.includes(k);
  facChoisis = coche ? [...facChoisis, k] : facChoisis.filter(x => x !== k);
  aCoche(coche);
  afficherFacultatifs();
});
$("btn-fac-valider").addEventListener("click", () => fermerFacultatifs(true));
$("btn-fac-aucun").addEventListener("click", () => { facChoisis = []; fermerFacultatifs(true); });
$("btn-facultatifs").addEventListener("click", ouvrirFacultatifs);
// Toucher le fond sombre autour d'une fenêtre la ferme (et demande si l'objet a été modifié)
document.querySelectorAll(".fenetre").forEach(f => f.addEventListener("click", e => {
  if (e.target !== f) return;
  if (f.id === "fenetre-facultatifs") fermerFacultatifs(false);
  else quitterFenetreObjet();
}));

// --- Ajouter un objet pendant la préparation ---
// Par défaut juste pour cette sortie ; case à cocher pour l'ajouter aussi à une des listes.
$("btn-ajout-ponctuel").addEventListener("click", () => {
  const form = $("form-ponctuel");
  form.hidden = !form.hidden;
  $("btn-ajout-ponctuel").classList.toggle("ouvert", !form.hidden);
  if (form.hidden) return;
  const sel = $("ponctuel-sac");
  sel.innerHTML = optionsContenants(sel.value || "poches");
  const listes = etat.selection.map(id => etat.listes.find(l => l.id === id)).filter(Boolean);
  $("ponctuel-liste").innerHTML = listes.map(l => `<option value="${l.id}">${echapper(l.nom)}</option>`).join("");
  $("ponctuel-garder").checked = false;
  $("ponctuel-nom").focus();
});

function ajouterPonctuel(obj) {
  const k = cle(obj.nom);
  if (fusionner().some(o => o.cle === k)) { afficherToast(`« ${obj.nom} » est déjà dans la liste`, null); return; }
  etat.ponctuel.retraits = etat.ponctuel.retraits.filter(x => x !== k); // s'il avait été retiré, il revient
  const garder = $("ponctuel-garder").checked && etat.listes.find(l => l.id === $("ponctuel-liste").value);
  if (garder) {
    if (!garder.objets.some(o => cle(o.nom) === k)) garder.objets.push({ ...obj, id: nouvelId() });
  } else {
    etat.ponctuel.ajouts.push({ ...obj, id: nouvelId() });
  }
  ajoute(); // petit « pop »
  if (animationsCompletes()) animLigne = { cle: k, type: "ajout" }; // la nouvelle ligne apparaît en surbrillance
  sauver();
  $("ponctuel-nom").value = "";
  $("ponctuel-qte").value = "";
  afficherSuggestionsPonctuel();
  afficherChecklist();
  afficherToast(garder ? `« ${obj.nom} » ajouté, et gardé dans « ${garder.nom} »` : `« ${obj.nom} » ajouté pour cette sortie`, null);
  $("ponctuel-nom").focus();
}
$("form-ponctuel").addEventListener("submit", e => {
  e.preventDefault();
  const nom = $("ponctuel-nom").value.trim();
  if (!nom) return;
  const qte = parseInt($("ponctuel-qte").value, 10);
  ajouterPonctuel({ nom, qte: qte > 1 ? qte : 1, sac: $("ponctuel-sac").value });
});

// --- Modifier une liste ---
$("nom-liste").addEventListener("change", () => {
  const nom = $("nom-liste").value.trim();
  if (!listeEnCours) return;
  if (!nom) { $("nom-liste").value = listeEnCours.nom; return; }
  listeEnCours.nom = nom;
  sauver();
  afficherEditionListe(listeEnCours); // l'icône devinée peut changer avec le nom
});
$("btn-suppr-liste").addEventListener("click", () => {
  const l = listeEnCours;
  if (!l) return;
  supprimerAvecAnnulation(`Liste « ${l.nom} » supprimée`, () => {
    etat.listes = etat.listes.filter(x => x.id !== l.id);
    etat.selection = etat.selection.filter(x => x !== l.id);
  });
  retour();
});
// Toucher un objet ouvre la fenêtre « Modifier l'objet » ; la croix le supprime (avec Annuler)
$("objets-liste").addEventListener("click", e => {
  const l = listeEnCours;
  if (!l) return;
  const b = e.target.closest("[data-suppr-objet]");
  if (b) {
    const o = l.objets.find(x => x.id === b.dataset.supprObjet);
    // splice (et pas filter) : l'objet est retiré du vrai tableau, même pour « Toujours proposés »
    supprimerAvecAnnulation(`« ${o.nom} » supprimé`, () => { l.objets.splice(l.objets.indexOf(o), 1); });
    return;
  }
  const ligne = e.target.closest("[data-objet]");
  if (!ligne || e.target.closest(".poignee")) return;
  const o = l.objets.find(x => x.id === ligne.dataset.objet);
  if (o) ouvrirFenetreObjet(l, o);
});
$("btn-ajout-objet").addEventListener("click", () => { if (listeEnCours) ouvrirFenetreObjet(listeEnCours, null); });

// --- Réglages : météo ---
// Recherche d'une ville (Open-Meteo), puis choix dans la liste des propositions
let villesTrouvees = [];
$("form-ville").addEventListener("submit", async e => {
  e.preventDefault();
  const nom = $("ville-nom").value.trim();
  if (!nom) return;
  $("villes-trouvees").innerHTML = `<p class="aide">Recherche…</p>`;
  try {
    villesTrouvees = await rechercherVille(nom);
    $("villes-trouvees").innerHTML = villesTrouvees.length
      ? villesTrouvees.map((v, i) => `<button class="ligne-ajout" data-ville="${i}">${icone("map-pin")}${echapper(v.nom)}<span class="source">${echapper(v.detail)}</span></button>`).join("")
      : `<p class="aide">Aucune ville trouvée.</p>`;
  } catch (err) {
    $("villes-trouvees").innerHTML = `<p class="aide">Recherche impossible (pas de réseau ?).</p>`;
  }
});
$("villes-trouvees").addEventListener("click", e => {
  const b = e.target.closest("[data-ville]");
  const v = b && villesTrouvees[+b.dataset.ville];
  if (!v) return;
  etat.meteo.ville = v;
  etat.meteo.choix = null; // nouvelle ville : on repart sur la météo auto
  sauver();
  $("ville-nom").value = "";
  $("villes-trouvees").innerHTML = "";
  meteoDonnees = null;
  afficherReglages();
  majMeteo();
});
// Seuils : enregistrés dès qu'on quitte le champ
["pluie", "froid", "chaud", "vent"].forEach(k => $("seuil-" + k).addEventListener("change", e => {
  const n = parseInt(e.target.value, 10);
  if (Number.isNaN(n)) { e.target.value = etat.meteo.seuils[k]; return; }
  etat.meteo.seuils[k] = n;
  sauver();
}));

// --- Réglages : contenants ---
$("form-sac").addEventListener("submit", e => {
  e.preventDefault();
  const nom = $("sac-nom").value.trim();
  if (!nom) return;
  etat.sacs.push({ id: nouvelId(), nom, couleur: couleurLibre() });
  sauver();
  $("sac-nom").value = "";
  afficherReglages();
});
$("liste-sacs").addEventListener("change", e => {
  const bloc = e.target.closest("[data-sac]");
  const s = bloc && etat.sacs.find(x => x.id === bloc.dataset.sac);
  if (!s) return;
  const nom = e.target.value.trim();
  if (nom) { s.nom = nom; sauver(); afficherReglages(); } else e.target.value = s.nom;
});
$("liste-sacs").addEventListener("click", e => {
  const b = e.target.closest("button");
  if (!b) return;
  const bloc = b.closest("[data-sac]");
  if (b.dataset.couleur && bloc) {
    if (bloc.dataset.sac === "poches") etat.poches.couleur = b.dataset.couleur;
    else { const s = etat.sacs.find(x => x.id === bloc.dataset.sac); if (s) s.couleur = b.dataset.couleur; }
    sauver();
    afficherReglages();
    return;
  }
  if (b.dataset.supprSac) {
    const s = etat.sacs.find(x => x.id === b.dataset.supprSac);
    supprimerAvecAnnulation(`Sac « ${s.nom} » supprimé`, () => {
      etat.sacs = etat.sacs.filter(x => x.id !== s.id);
    });
  }
});

// --- Suggestions pendant la saisie d'un objet ---
// Propose les objets déjà présents dans mes autres listes (sans accents ni majuscules :
// « gou » trouve « Gourde »). En choisir un l'ajoute avec son contenant et son icône.
// « deja » = les noms (en minuscules) à ne pas proposer, car déjà présents.
function suggestions(texte, deja) {
  const q = simplifier(texte.trim());
  if (!q) return [];
  const vus = new Map();
  etat.listes.forEach(l => l.objets.forEach(o => {
    const k = cle(o.nom);
    if (!deja.has(k) && !vus.has(k) && simplifier(o.nom).includes(q)) vus.set(k, o);
  }));
  // Ceux qui COMMENCENT par le texte tapé passent en premier
  return [...vus.values()]
    .sort((a, b) => simplifier(b.nom).startsWith(q) - simplifier(a.nom).startsWith(q))
    .slice(0, 5);
}
// Boutons de suggestions : icône, nom, et étiquette colorée du contenant
function htmlSuggestions(liste) {
  return liste.map((o, i) => {
    const c = contenants().find(x => x.id === o.sac) || SANS_SAC;
    return `<button type="button" class="suggestion" data-suggestion="${i}">
      ${icone(iconeObjet(o))}<span class="nom">${echapper(o.nom)}</span>
      <span class="etiquette coul-${c.couleur}">${echapper(c.nom)}</span></button>`;
  }).join("");
}
// Checklist : on ne propose pas ce qui est déjà à prendre
let suggestionsPonctuel = [];
function afficherSuggestionsPonctuel() {
  suggestionsPonctuel = suggestions($("ponctuel-nom").value, new Set(fusionner().map(o => o.cle)));
  $("suggestions-ponctuel").innerHTML = htmlSuggestions(suggestionsPonctuel);
}
$("ponctuel-nom").addEventListener("input", afficherSuggestionsPonctuel);
$("suggestions-ponctuel").addEventListener("click", e => {
  const b = e.target.closest("[data-suggestion]");
  const modele = b && suggestionsPonctuel[+b.dataset.suggestion];
  if (!modele) return;
  const sac = contenants().some(c => c.id === modele.sac) ? modele.sac : $("ponctuel-sac").value;
  const qteTapee = parseInt($("ponctuel-qte").value, 10);
  const obj = { nom: modele.nom, qte: qteTapee > 1 ? qteTapee : (modele.qte || 1), sac };
  if (modele.icone) obj.icone = modele.icone;
  ajouterPonctuel(obj);
});

// --- Glisser pour réordonner ---
// On attrape une ligne par sa poignée, on la promène, on lâche : l'appli relit
// l'ordre des lignes à l'écran et l'enregistre (fonction « auLacher »).
// Marche au doigt comme à la souris (« pointer » = doigt, souris ou stylet).
// On écoute le doigt sur TOUTE la page (document) : quand l'appli déplace la ligne
// pendant le glisser, le navigateur « perd » la poignée, mais la page, elle, reste là.
function rendreTriable(conteneur, selecteur, auLacher) {
  conteneur.addEventListener("pointerdown", e => {
    const prise = e.target.closest(".poignee");
    const ligne = prise && !prise.classList.contains("vide-poignee") && prise.closest(selecteur);
    if (!ligne) return;
    e.preventDefault();
    const doigt = e.pointerId; // on ne suit que ce doigt-là (si un 2e doigt touche l'écran)
    // Où le doigt a attrapé la ligne (en pixels depuis son bord haut) : on garde
    // ce décalage pour que la ligne reste « collée » au doigt pendant tout le trajet
    const prisA = e.clientY - ligne.getBoundingClientRect().top;
    let decalage = 0; // de combien de pixels la ligne est poussée (vers le bas si positif)
    let dernierY = e.clientY;
    ligne.classList.add("glisse");
    ligne.style.pointerEvents = "none"; // pour « voir » la ligne qui est en dessous du doigt
    ligne.style.transition = "box-shadow .12s"; // pas de retard : la ligne colle au doigt
    attrape(); // petit tic

    // Place la ligne pile sous le doigt. Sa « vraie » place (sans décalage) = sa position
    // à l'écran moins le décalage actuel ; on calcule le décalage qu'il faut pour suivre le doigt.
    const suivre = () => {
      const vraieHaut = ligne.getBoundingClientRect().top - decalage;
      decalage = dernierY - prisA - vraieHaut;
      ligne.style.transform = `translateY(${decalage}px) scale(1.04)`;
    };
    // Change la ligne de place dans la liste, et fait glisser en douceur les autres lignes
    // qui bougent (technique « FLIP » : on note où elles étaient, on les déplace, puis on
    // les anime depuis leur ancienne position jusqu'à la nouvelle)
    const voisines = () => [...conteneur.querySelectorAll(selecteur + ", .titre-section")].filter(x => x !== ligne);
    const deplacer = action => {
      cran(); // tic léger : la ligne passe une autre ligne
      const avant = new Map(voisines().map(x => [x, x.getBoundingClientRect().top]));
      action();
      for (const [x, haut] of avant) {
        const ecart = haut - x.getBoundingClientRect().top;
        if (ecart) x.animate([{ transform: `translateY(${ecart}px)` }, { transform: "none" }], { duration: 160, easing: "ease-out" });
      }
      suivre();
    };

    const bouger = ev => {
      if (ev.pointerId !== doigt) return;
      ev.preventDefault();
      dernierY = ev.clientY;
      // Défilement automatique près des bords de l'écran
      if (ev.clientY < 80) window.scrollBy(0, -14);
      else if (ev.clientY > innerHeight - 80) window.scrollBy(0, 14);
      suivre();
      const sous = document.elementFromPoint(ev.clientX, ev.clientY);
      const cible = sous && sous.closest(selecteur + ", .titre-section, .sous-meteo");
      if (!cible || cible === ligne || !conteneur.contains(cible)) return;
      const r = cible.getBoundingClientRect();
      // Sur un bandeau de contenant : on se place juste en dessous (en tête de ce contenant)
      const apres = cible.matches(".titre-section, .sous-meteo") || ev.clientY > r.top + r.height / 2;
      if (apres && cible.nextElementSibling !== ligne) deplacer(() => cible.after(ligne));
      else if (!apres && cible.previousElementSibling !== ligne) deplacer(() => cible.before(ligne));
    };
    const lacher = ev => {
      if (ev.pointerId !== doigt) return;
      document.removeEventListener("pointermove", bouger);
      document.removeEventListener("pointerup", lacher);
      document.removeEventListener("pointercancel", lacher);
      lache();
      // La ligne se « pose » : elle revient en douceur à sa place, puis on enregistre
      ligne.style.transition = "transform .15s ease-out";
      ligne.style.transform = "translateY(0) scale(1)";
      setTimeout(() => {
        ligne.classList.remove("glisse");
        ligne.style.transform = ligne.style.transition = ligne.style.pointerEvents = "";
        auLacher();
      }, 160);
    };
    document.addEventListener("pointermove", bouger, { passive: false });
    document.addEventListener("pointerup", lacher);
    document.addEventListener("pointercancel", lacher);
  });
}

// Accueil : l'ordre des listes
rendreTriable($("liste-listes"), "[data-choisir]", () => {
  const ordre = [...$("liste-listes").querySelectorAll("[data-choisir]")].map(li => li.dataset.choisir);
  etat.listes.sort((a, b) => ordre.indexOf(a.id) - ordre.indexOf(b.id));
  sauver();
  afficherAccueil();
});

// Modifier une liste : l'ordre des objets, et leur contenant (celui du bandeau au-dessus).
// Glissé dans « Spécial Météo » : l'objet prend la météo du sous-titre au-dessus (« Si pluie »...) ;
// glissé hors de ce cadre : il redevient un objet de tous les jours (et garde son vrai contenant).
rendreTriable($("objets-liste"), "[data-objet]", () => {
  const l = listeEnCours;
  if (!l) return;
  let sac = null, meteo = null;
  const nouvelOrdre = [];
  for (const el of $("objets-liste").querySelectorAll(".titre-section, .sous-meteo, [data-objet]")) {
    if (el.classList.contains("titre-section")) { sac = el.dataset.sac; meteo = null; }
    else if (el.classList.contains("sous-meteo")) meteo = el.dataset.meteoSous;
    else {
      const o = l.objets.find(x => x.id === el.dataset.objet);
      if (!o) continue;
      if (sac === "meteo") o.meteo = meteo || o.meteo || METEOS[0].id;
      else {
        delete o.meteo;
        if (sac && sac !== "?") o.sac = sac; // « Sans sac » ne change rien
      }
      nouvelOrdre.push(o);
    }
  }
  // Sécurité : on ne perd jamais un objet qui n'aurait pas été retrouvé à l'écran
  l.objets.forEach(o => { if (!nouvelOrdre.includes(o)) nouvelOrdre.push(o); });
  // On remplace le contenu du vrai tableau (indispensable pour « Toujours proposés »)
  l.objets.splice(0, l.objets.length, ...nouvelOrdre);
  sauver();
  afficherEditionListe(l);
});

// Prêt à partir : l'ordre et le sac des objets, JUSTE POUR CETTE SORTIE (les listes ne changent pas)
rendreTriable($("checklist"), "[data-cle]", () => {
  const actuels = new Map(fusionner().map(o => [o.cle, o]));
  let sac = null;
  const ordre = [];
  // On lit bandeaux et objets dans l'ordre de l'écran (ils sont rangés dans des « boîtes »)
  for (const el of $("checklist").querySelectorAll(".titre-section, [data-cle]")) {
    if (el.classList.contains("titre-section")) sac = el.dataset.sac;
    else if (el.dataset.cle) {
      const k = el.dataset.cle;
      ordre.push(k);
      const o = actuels.get(k);
      // Glissé sous un autre bandeau : on note le nouveau sac pour cette sortie
      if (o && sac && sac !== "?" && sac !== "meteo" && !o.meteo && o.sac !== sac) {
        etat.ponctuel.deplaces = etat.ponctuel.deplaces.filter(d => d.cle !== k);
        etat.ponctuel.deplaces.push({ cle: k, sac });
      }
    }
  }
  etat.ponctuel.ordre = ordre;
  sauver();
  afficherChecklist();
});

// Bouton « ranger » du bandeau : active / désactive le mode sur l'écran en cours
document.querySelectorAll("[data-ranger]").forEach(b => b.addEventListener("click", () => {
  modeRanger = !modeRanger;
  grilleOuverte = null;
  // Le formulaire « Ajouter pour cette sortie » se cache pendant qu'on range
  $("form-ponctuel").hidden = true;
  $("btn-ajout-ponctuel").classList.remove("ouvert");
  router();
}));

// Réglages : l'ordre des sacs (Poches reste toujours en premier)
rendreTriable($("liste-sacs"), ".contenant", () => {
  const ordre = [...$("liste-sacs").querySelectorAll(".contenant")].map(el => el.dataset.sac);
  etat.sacs.sort((a, b) => ordre.indexOf(a.id) - ordre.indexOf(b.id));
  sauver();
  afficherReglages();
});

// ---------- 6. Export / import Excel ----------
// Fichier : feuille « Listes » (une ligne par objet), feuille « Endroits » (icône de
// chaque liste) et feuille « Sacs » (contenants, couleur, icône).
// Colonne « Icône » vide = icône devinée automatiquement d'après le nom.

// Appelé par Réglages › Données (et le rappel de sauvegarde) : true si le fichier est parti
async function exporterExcel() {
  try {
    const ExcelJS = await chargerExcelJS();
    const classeur = new ExcelJS.Workbook();
    classeur.creator = "Stuff to go";
    const lignes = [];
    // La liste spéciale « Toujours proposés » est exportée avec les autres, sous un nom réservé
    [...etat.listes, listeToujours()].forEach(l => {
      const nomL = l.special ? NOM_TOUJOURS : l.nom;
      // Objets rangés par contenant pour que le fichier soit lisible
      const ordre = contenants().map(c => c.id);
      const rang = sac => { const i = ordre.indexOf(sac); return i < 0 ? 999 : i; }; // « Sans sac » à la fin
      [...l.objets]
        .sort((a, b) => rang(a.sac) - rang(b.sac))
        .forEach(o => lignes.push({ liste: nomL, contenant: nomContenant(o.sac), objet: o.nom, qte: o.qte || 1, icone: o.icone || "",
          meteo: o.meteo ? nomMeteo(o.meteo) : "", facultatif: o.facultatif ? "Oui" : "" }));
      if (!l.objets.length && !l.special) lignes.push({ liste: nomL, contenant: "", objet: "", qte: "", icone: "", meteo: "", facultatif: "" }); // garde les listes vides
    });
    ajouterFeuille(classeur, "Listes", [
      { header: "Liste", key: "liste", width: 22 },
      { header: "Contenant", key: "contenant", width: 18 },
      { header: "Objet", key: "objet", width: 30 },
      { header: "Quantité", key: "qte", width: 11 },
      { header: "Icône", key: "icone", width: 16 },
      { header: "Météo", key: "meteo", width: 11 },
      { header: "Facultatif", key: "facultatif", width: 12 }
    ], lignes);
    ajouterFeuille(classeur, "Endroits", [
      { header: "Liste", key: "liste", width: 26 },
      { header: "Icône", key: "icone", width: 16 }
    ], etat.listes.map(l => ({ liste: l.nom, icone: l.icone || "" })));
    ajouterFeuille(classeur, "Sacs", [
      { header: "Ordre", key: "ordre", width: 8 },
      { header: "Sac", key: "sac", width: 24 },
      { header: "Couleur", key: "couleur", width: 12 },
      { header: "Icône", key: "icone", width: 16 }
    ], contenants().map((c, i) => ({ ordre: i, sac: c.nom, couleur: c.couleur, icone: c.icone || "" })));
    await telechargerClasseur(classeur, NOM_APPLI);
    return true;
  } catch (err) {
    afficherToast("Export impossible : " + err.message, null);
    return false;
  }
}

$("fichier-import").addEventListener("change", async e => {
  const fichier = e.target.files[0];
  e.target.value = ""; // pour pouvoir réimporter le même fichier plus tard
  if (!fichier) return;
  if (!confirm("Remplacer toutes tes listes et tes sacs par le contenu de ce fichier ?")) return;
  try {
    const classeur = await lireClasseur(fichier);
    const lignesListes = lireFeuille(classeur.getWorksheet("Listes"));
    const lignesSacs = lireFeuille(classeur.getWorksheet("Sacs"));
    const lignesEndroits = lireFeuille(classeur.getWorksheet("Endroits"));
    if (!lignesListes.length) throw new Error("feuille « Listes » introuvable ou vide");

    // On n'accepte que des couleurs et icônes connues (un fichier modifié à la main
    // pourrait contenir n'importe quoi). Inconnue = on laisse l'appli décider.
    const avecIcone = (obj, nom) => { if (ICONES_CHOIX.includes(nom)) obj.icone = nom; return obj; };
    const couleurValide = k => COULEURS.includes(k) ? k : null;

    // Les contenants : on réutilise les identifiants existants quand le nom correspond
    const poches = { couleur: "jaune" };
    const sacs = [];
    const trouverSac = nom => {
      if (!nom || cle(nom) === "poches") return "poches";
      let s = sacs.find(x => cle(x.nom) === cle(nom));
      if (!s) {
        const ancien = etat.sacs.find(x => cle(x.nom) === cle(nom));
        const prises = [poches.couleur, ...sacs.map(x => x.couleur)];
        s = { id: ancien ? ancien.id : nouvelId(), nom, couleur: COULEURS.find(k => !prises.includes(k)) || "gris" };
        sacs.push(s);
      }
      return s.id;
    };
    lignesSacs.forEach(l => {
      const id = trouverSac(l["Sac"]);
      const cible = id === "poches" ? poches : sacs.find(x => x.id === id);
      if (couleurValide(l["Couleur"])) cible.couleur = l["Couleur"];
      avecIcone(cible, l["Icône"]);
    });

    const listes = [];
    const trouverListe = nomListe => {
      let liste = listes.find(x => x.nom === nomListe);
      if (!liste) {
        const ancienne = etat.listes.find(x => x.nom === nomListe);
        liste = { id: ancienne ? ancienne.id : nouvelId(), nom: nomListe, objets: [] };
        listes.push(liste);
      }
      return liste;
    };
    lignesEndroits.forEach(l => { if (l["Liste"]) avecIcone(trouverListe(l["Liste"]), l["Icône"]); });
    // Colonnes Météo et Facultatif (absentes des fichiers d'avant la v1.4 : pas grave)
    const meteoDe = nom => (METEOS.find(m => simplifier(m.nom) === simplifier(String(nom || ""))) || {}).id;
    const toujours = { objets: [] };
    lignesListes.forEach(l => {
      if (!l["Liste"]) return;
      const liste = l["Liste"] === NOM_TOUJOURS ? toujours : trouverListe(l["Liste"]);
      if (l["Objet"] && !liste.objets.some(o => cle(o.nom) === cle(l["Objet"]))) {
        const qte = parseInt(l["Quantité"], 10);
        const o = avecIcone({ id: nouvelId(), nom: l["Objet"], qte: qte > 1 ? qte : 1, sac: trouverSac(l["Contenant"]) }, l["Icône"]);
        const m = meteoDe(l["Météo"]);
        if (m) o.meteo = m;
        if (simplifier(String(l["Facultatif"] || "")) === "oui" && liste !== toujours) o.facultatif = true;
        liste.objets.push(o);
      }
    });

    supprimerAvecAnnulation(`Import terminé : ${listes.length} liste(s)`, () => {
      etat.poches = poches;
      etat.sacs = sacs;
      etat.listes = listes;
      etat.toujours = toujours;
      etat.selection = etat.selection.filter(id => listes.some(l => l.id === id));
    });
  } catch (err) {
    afficherToast("Import impossible : " + err.message, null);
  }
});

// ---------- 7. Démarrage ----------

// Service worker : permet d'ouvrir l'appli sans réseau et de l'installer
if ("serviceWorker" in navigator && location.protocol === "https:") {
  // updateViaCache "none" : pour savoir s'il existe une nouvelle version, toujours
  // demander sw.js au serveur, jamais à la mémoire du téléphone
  navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then(reg => {
    // Sur Android, l'appli installée reste souvent ouverte en arrière-plan :
    // à chaque retour dessus, on vérifie s'il y a une mise à jour
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") reg.update().catch(() => {});
    });
  }).catch(() => {}); // pas de gardien possible (navigateur trop ancien...) : l'appli marche quand même
  // Quand la nouvelle version prend le relais, on recharge la page une fois pour l'afficher
  // (sauf à la toute première installation, où il n'y avait pas d'ancienne version)
  const avaitUneVersion = !!navigator.serviceWorker.controller;
  let dejaRecharge = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!avaitUneVersion || dejaRecharge) return;
    dejaRecharge = true;
    location.reload();
  });
}

// En revenant sur l'appli (elle reste souvent ouverte en arrière-plan), on rafraîchit la météo
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") majMeteo(); });
if (MODE_DEMO) demarrerDemo(); else demarrerFirebase();

