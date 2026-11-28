// Name lexicon used by the Polish morphology (src/core/resolve/morph-pl.ts) and by the surrogate generator.
// Pure data + tiny parsers, no DOM / Node APIs. Every list is a space-separated string so the module stays small
// (≈9 KB minified) and is parsed once on first use.
//
// Conventions
//  - Polish first names are listed in the nominative. Irregular oblique stems (fleeting "e": Marek → Mark-a,
//    Paweł → Pawł-a, Aleksander → Aleksandr-a) are written as `Lemma:Oblique`.
//  - Gender comes from the list a name is in (male / female); nothing is guessed from the ending here.
//  - Foreign (EN/DE/other EU) given names are indeclinable for our purposes; they only provide gender and origin.

/** Masculine Polish first names that decline like consonant-final nouns (Jan, Jana, Janowi, Janem, Janie). */
const PL_MALE_CONS =
  "Adam Adolf Adrian Albert Aleksander:Aleksandr Alfred Andrzej Antoni* Arkadiusz Arnold Artur August Bartłomiej " +
  "Bartosz Benedykt Bernard Błażej Bogdan Bogumił Bogusław Bolesław Bonifacy* Borys Bronisław Cezary* Cyprian Czesław " +
  "Damian Daniel Dariusz Dawid Dominik Edmund Edward Emil Eryk Eugeniusz Fabian Feliks Filip Florian Franciszek:Franciszk " +
  "Fryderyk Gabriel Gerard Grzegorz Gustaw Henryk Hieronim Hubert Ignacy* Igor Ireneusz Jacek:Jack Jakub Jan Janusz " +
  "Jarosław Jerzy* Joachim Józef Julian Juliusz Kacper:Kacpr Kajetan Kamil Karol Kazimierz Konrad Konstanty* Krystian " +
  "Krzysztof Ksawery* Lech Leon Leonard Leszek:Leszk Lucjan Ludwik Łukasz Maciej Maksymilian Marcel Marcin Marek:Mark " +
  "Marian Mariusz Mateusz Maurycy* Michał Mieczysław Mikołaj Milan Miłosz Mirosław Nikodem Norbert Oliwer Oskar " +
  "Patryk Paweł:Pawł Piotr Przemysław Radosław Rafał Remigiusz Robert Roman Rudolf Ryszard Sebastian Sławomir Stanisław " +
  "Stefan Szczepan Szymon Tadeusz Teodor Tobiasz Tomasz Tymon Tymoteusz Wacław Waldemar Walenty* Wawrzyniec:Wawrzyńc " +
  "Wiesław Wiktor Wincenty* Wit Witold Władysław Włodzimierz Wojciech Zbigniew Zdzisław Zenon Zygmunt Ernest Leopold " +
  "Kornel Ludomir Lesław Wojsław Dobromir Bożydar Radomir";

/** Masculine names declining like feminine -a nouns (Kuba, Kuby, Kubie...). */
const PL_MALE_A = "Kuba Barnaba Bonawentura Kosma Jarema Zawisza Bonawentura";

/** Feminine Polish first names (all -a declension unless listed in PL_FEMALE_INDECL). */
const PL_FEMALE_A =
  "Ada Adela Adrianna Agata Agnieszka Aldona Aleksandra Alicja Alina Amelia Aneta Angelika Aniela Anna Antonina Barbara " +
  "Beata Bogumiła Bogusława Bożena Bronisława Celina Czesława Danuta Daria Dominika Dorota Edyta Elwira Eliza Elżbieta " +
  "Emilia Ewa Ewelina Felicja Gabriela Grażyna Halina Hanna Helena Henryka Ilona Irena Iwona Izabela Jadwiga Jagoda " +
  "Jana Janina Joanna Jolanta Józefa Judyta Julia Julianna Justyna Kamila Karina Karolina Katarzyna Klara Klaudia " +
  "Kinga Krystyna Laura Lena Leokadia Lidia Liliana Lucyna Ludmiła Łucja Magdalena Maja Malwina Małgorzata Marianna " +
  "Maria Marianna Mariola Marlena Marta Martyna Marzena Michalina Milena Mirosława Monika Nadia Natalia Natasza " +
  "Nikola Oliwia Olga Patrycja Paula Paulina Regina Renata Roksana Róża Sabina Sandra Stanisława Stefania Sylwia " +
  "Tamara Teresa Urszula Wanda Weronika Wiesława Wiktoria Wioletta Zdzisława Zenona Zofia Zuzanna Żaneta Genowefa " +
  "Wiesława Władysława Jarosława Bogna Dagmara Gertruda Hilda Iga Ksenia Lilianna Marcelina Matylda Pola Tola";

/** Feminine names that do not decline in practice. */
const PL_FEMALE_INDECL = "Beatrycze Noemi Miriam Ruth Nel Abigail Nikol Rachel Carmen Inez";

/** Common English given names (male / female). */
const EN_MALE =
  "James John Robert Michael William David Richard Joseph Thomas Charles Christopher Daniel Matthew Anthony Mark Steven " +
  "Paul Andrew Joshua Kevin Brian George Edward Oliver Harry Jack Jacob Noah Charlie Oscar Leo Henry Alfie Arthur " +
  "Freddie Archie Theo Isaac Samuel Benjamin Lucas Ethan Simon Peter Philip Stephen Ian Graham Neil Martin Patrick Liam " +
  "Connor Ryan Nathan Luke Owen Callum Lewis Gary Keith Craig Stuart Alan Colin Frank Gregory Raymond Scott Timothy";
const EN_FEMALE =
  "Mary Patricia Jennifer Linda Elizabeth Susan Jessica Sarah Karen Nancy Lisa Margaret Emily Emma Olivia Isla Ava Mia " +
  "Grace Lily Sophie Chloe Charlotte Hannah Rebecca Laura Rachel Claire Helen Alice Lucy Ella Evie Ruby Florence Freya " +
  "Poppy Megan Lauren Amy Katie Victoria Natalie Zoe Abigail Harriet Eleanor Joanne Louise Catherine Caroline Fiona " +
  "Gillian Jane Judith Kate Kelly Michelle Nicola Rose Samantha Sharon Stephanie Tracy Wendy";

/** Common German given names (male / female). */
const DE_MALE =
  "Klaus Jürgen Hans Peter Wolfgang Michael Thomas Andreas Stefan Frank Uwe Dieter Günter Horst Matthias Markus " +
  "Sebastian Tobias Florian Lukas Felix Jonas Maximilian Paul Leon Finn Elias Moritz Niklas Tim Ralf Bernd Heinz Helmut " +
  "Werner Karl Fritz Dirk Jörg Holger Torsten Manfred Rainer Gerhard Volker Christian Alexander Johannes Philipp";
const DE_FEMALE =
  "Sabine Petra Andrea Claudia Susanne Monika Birgit Ute Karin Gabriele Ursula Renate Heike Kerstin Anja Nicole " +
  "Stefanie Katrin Julia Laura Lea Lena Hannah Anna Leonie Emma Mia Sophie Marie Johanna Greta Ingrid Brigitte Helga " +
  "Gisela Elke Silke Martina Simone Tanja Katharina Christina Franziska Doris Jutta Angelika Bettina Cornelia";

/** Other EU given names often met in Polish legal/commercial documents. */
const OTHER_MALE =
  "Pierre Jean Luc François Antoine Giovanni Marco Luca Matteo Carlos José Juan Javier Pedro Jan Jiří Petr Pavel Tomáš Lars Erik Sven Olaf";
const OTHER_FEMALE =
  "Marie Claire Sophie Camille Giulia Francesca Chiara Elena Carmen Lucía Ana Isabel Petra Eva Ingrid Astrid Karin";

export type Gender = "m" | "f";
export type NameOrigin = "pl" | "en" | "de" | "other";

/** Declension class of a word in a personal name. */
export type DeclClass =
  | "m-cons" // consonant-final masculine noun (Jan, Nowak, Mazur, Gołąb)
  | "m-adj" // masculine adjective (Kowalski, Jerzy, Antoni)
  | "f-adj" // feminine adjective (Kowalska, Wolna)
  | "a-noun" // -a noun, any gender (Anna, Zofia, Kuba, Zaręba, Sikora)
  | "indecl"; // does not decline (female consonant surnames, foreign names)

export interface FirstNameEntry {
  lemma: string;
  gender: Gender;
  cls: DeclClass;
  /** Oblique stem for m-cons names with a fleeting vowel (Marek → Mark). */
  oblique?: string;
  origin: NameOrigin;
}

const words = (s: string): string[] => s.split(/\s+/).filter(Boolean);

let FIRST: Map<string, FirstNameEntry[]> | null = null;

function build(): Map<string, FirstNameEntry[]> {
  const m = new Map<string, FirstNameEntry[]>();
  const add = (e: FirstNameEntry) => {
    const k = e.lemma.toLowerCase();
    const arr = m.get(k);
    if (!arr) m.set(k, [e]);
    else if (!arr.some((x) => x.gender === e.gender && x.cls === e.cls)) arr.push(e);
  };
  for (const w of words(PL_MALE_CONS)) {
    const adj = w.endsWith("*");
    const raw = adj ? w.slice(0, -1) : w;
    const [lemma, oblique] = raw.split(":");
    add({ lemma, gender: "m", cls: adj ? "m-adj" : "m-cons", oblique, origin: "pl" });
  }
  for (const w of words(PL_MALE_A)) add({ lemma: w, gender: "m", cls: "a-noun", origin: "pl" });
  for (const w of words(PL_FEMALE_A)) add({ lemma: w, gender: "f", cls: "a-noun", origin: "pl" });
  for (const w of words(PL_FEMALE_INDECL)) add({ lemma: w, gender: "f", cls: "indecl", origin: "pl" });
  // Foreign names: indeclinable; a Polish entry with the same spelling wins for class (it declines in Polish text).
  const foreign: Array<[string, Gender, NameOrigin]> = [
    ...words(EN_MALE).map((w) => [w, "m", "en"] as [string, Gender, NameOrigin]),
    ...words(EN_FEMALE).map((w) => [w, "f", "en"] as [string, Gender, NameOrigin]),
    ...words(DE_MALE).map((w) => [w, "m", "de"] as [string, Gender, NameOrigin]),
    ...words(DE_FEMALE).map((w) => [w, "f", "de"] as [string, Gender, NameOrigin]),
    ...words(OTHER_MALE).map((w) => [w, "m", "other"] as [string, Gender, NameOrigin]),
    ...words(OTHER_FEMALE).map((w) => [w, "f", "other"] as [string, Gender, NameOrigin]),
  ];
  for (const [w, g, origin] of foreign) {
    const k = w.toLowerCase();
    if (m.get(k)?.some((x) => x.gender === g)) continue;
    add({ lemma: w, gender: g, cls: "indecl", origin });
  }
  return m;
}

/** All known first names (lower-cased lemma → entries; a spelling can be both male and female, e.g. "Jan"/"Jana"). */
export function firstNameLexicon(): Map<string, FirstNameEntry[]> {
  return (FIRST ??= build());
}

/** Lookup by nominative lemma (case-insensitive). */
export function lookupFirstName(lemma: string): FirstNameEntry[] {
  return firstNameLexicon().get(lemma.toLowerCase()) ?? [];
}

// ---------------------------------------------------------------------------------------------------------------
// Honorifics and titles that may precede a name (stripped before analysis, used as gender / case evidence)
// ---------------------------------------------------------------------------------------------------------------

export type Case = "nom" | "gen" | "dat" | "acc" | "ins" | "loc" | "voc";
export const CASES: readonly Case[] = ["nom", "gen", "dat", "acc", "ins", "loc", "voc"];

export interface Honorific {
  gender?: Gender;
  cases?: Case[];
}

/** Lower-cased honorific → gender / case evidence. Role nouns ("powódka", "pozwanego") are deliberately NOT here:
 *  in "pełnomocnik powódki Jan Kowalski" the role noun refers to another party (measured on the corpus). */
export const HONORIFICS: ReadonlyMap<string, Honorific> = new Map<string, Honorific>([
  ["pan", { gender: "m", cases: ["nom"] }],
  ["pana", { gender: "m", cases: ["gen", "acc"] }],
  ["panu", { gender: "m", cases: ["dat", "loc"] }],
  ["panem", { gender: "m", cases: ["ins"] }],
  ["panie", { gender: "m", cases: ["voc"] }],
  ["pani", { gender: "f", cases: ["nom", "gen", "dat", "loc", "voc"] }],
  ["panią", { gender: "f", cases: ["acc", "ins"] }],
  ["panna", { gender: "f", cases: ["nom"] }],
  ["mr", { gender: "m" }],
  ["mr.", { gender: "m" }],
  ["mrs", { gender: "f" }],
  ["mrs.", { gender: "f" }],
  ["ms", { gender: "f" }],
  ["ms.", { gender: "f" }],
  ["miss", { gender: "f" }],
  ["sir", { gender: "m" }],
  ["herr", { gender: "m" }],
  ["frau", { gender: "f" }],
  ["hr.", { gender: "m" }],
  ["fr.", { gender: "f" }],
  ["mme", { gender: "f" }],
  ["mme.", { gender: "f" }],
  ["sig.", { gender: "m" }],
  ["sig.ra", { gender: "f" }],
  // gender-neutral titles
  ["dr", {}],
  ["dr.", {}],
  ["prof.", {}],
  ["prof", {}],
  ["mgr", {}],
  ["inż.", {}],
  ["inz.", {}],
  ["mec.", {}],
  ["adw.", {}],
  ["r.pr.", {}],
  ["r. pr.", {}],
  ["red.", {}],
  ["ks.", { gender: "m" }],
  ["hab.", {}],
  ["dipl.-ing.", {}],
  ["ing.", {}],
  ["sędzia", {}],
  ["ssr", {}],
  ["sso", {}],
  ["ssa", {}],
  ["sn", {}],
  ["notariusz", {}],
  ["komornik", {}],
]);

/** Name particles that belong to the surname ("van der Berg", "de Gaulle"). */
export const NAME_PARTICLES: ReadonlySet<string> = new Set(
  words("von van der den de di da del della des du la le ten ter bin al el zu"),
);
