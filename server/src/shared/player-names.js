// player-names.js - Random player name generation for multiplayer rooms.
// Assigns a random name from a list of planets and famous astronomical stars.
// Names are assigned server-side and delivered to the client inside the
// init_state join response.

export const PLAYER_NAMES = [
  // Planets
  "Mercury",
  "Venus",
  "Earth",
  "Mars",
  "Jupiter",
  "Saturn",
  "Uranus",
  "Neptune",
  "Ceres",
  "Pluto",
  // Famous stars
  "Sirius",
  "Vega",
  "Polaris",
  "Betelgeuse",
  "Rigel",
  "Antares",
  "Altair",
  "Deneb",
  "Procyon",
  "Arcturus",
  "Spica",
  "Regulus",
  "Capella",
  "Aldebaran",
  "Fomalhaut",
  "Canopus",
  "Achernar",
  "Pollux",
  "Castor",
  "Bellatrix",
  "Alnilam",
  "Alnitak",
  "Mintaka",
  "Saiph",
  "Alnair",
  "Gacrux",
  "Acrux",
  "Mimosa",
  "Shaula",
  "Dschubba",
  "Sargas",
  "Navi",
  "Kaus",
  "Naos",
  "Suhail",
  "Mizar",
  "Alcor",
  "Dubhe",
  "Merak",
  "Phecda",
  "Megrez",
  "Alioth",
  "Alkaid",
  "Rasalhague",
  "Enif",
  "Markab",
  "Scheat",
  "Albireo",
  "Tarazed",
  "Denebola",
  "Alphecca",
  "Alcyone",
];

/**
 * Pick a random player name from the list, avoiding names that are already
 * taken (e.g. by other players currently connected to the same room).
 * If every name is taken, falls back to the full list so a name is always
 * returned.
 * @param {Set<string>} [taken] - Names to avoid assigning.
 * @returns {string} The player's name.
 */
export function randomPlayerName(taken = new Set()) {
  const available = PLAYER_NAMES.filter((name) => !taken.has(name));
  const pool = available.length > 0 ? available : PLAYER_NAMES;
  const index = Math.floor(Math.random() * pool.length);
  return pool[index];
}
