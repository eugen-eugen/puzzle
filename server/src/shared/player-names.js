// player-names.js - Random player name generation for multiplayer rooms.
// Assigns a random name from a list of planets and famous astronomical stars.
// Names are assigned server-side and delivered to the client inside the
// init_state join response.

const PLAYER_NAMES = [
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
 * Pick a random player name from the list.
 * @returns {string} The player's name.
 */
export function randomPlayerName() {
  const index = Math.floor(Math.random() * PLAYER_NAMES.length);
  return PLAYER_NAMES[index];
}