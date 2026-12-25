/**
 * Cricket delivery generator. Probabilities are tuned to feel like a real T20
 * innings: dots and singles dominate, boundaries and wickets are rarer, and
 * illegal deliveries occasionally add extras.
 */
export const SQUADS = Object.freeze({
  MUM: ['A. Sharma', 'R. Iyer', 'S. Yadav', 'P. Nair', 'D. Kulkarni', 'V. Rao', 'N. Bose', 'H. Shah', 'K. Pillai', 'J. Mehta', 'T. Desai'],
  DEL: ['K. Yadav', 'M. Singh', 'C. Pandey', 'L. Verma', 'B. Kumar', 'G. Sethi', 'F. Ali', 'O. Sharma', 'S. Gill', 'A. Reddy', 'Y. Chauhan'],
});

const OUTCOMES = [
  { type: 'dot', weight: 28 },
  { type: 'single', weight: 24 },
  { type: 'double', weight: 10 },
  { type: 'three', weight: 2 },
  { type: 'four', weight: 15 },
  { type: 'six', weight: 6 },
  { type: 'wide', weight: 6 },
  { type: 'no-ball', weight: 3 },
  { type: 'wicket', weight: 6 },
];

const WICKET_TYPES = ['bowled', 'caught', 'lbw', 'run out', 'stumped'];

function weightedPick(rng) {
  const total = OUTCOMES.reduce((sum, option) => sum + option.weight, 0);
  let roll = rng() * total;
  for (const option of OUTCOMES) {
    roll -= option.weight;
    if (roll <= 0) return option.type;
  }
  return 'dot';
}

function int(max, rng) {
  return Math.floor(rng() * max);
}

/** Return the scoring fields of one delivery; batsman/bowler are attached by the simulator. */
export function randomOutcome(rng = Math.random) {
  const type = weightedPick(rng);

  switch (type) {
    case 'single':
      return { runs: 1, extras: 0, extraType: 'none', isLegal: true, isWicket: false, wicketType: null };
    case 'double':
      return { runs: 2, extras: 0, extraType: 'none', isLegal: true, isWicket: false, wicketType: null };
    case 'three':
      return { runs: 3, extras: 0, extraType: 'none', isLegal: true, isWicket: false, wicketType: null };
    case 'four':
      return { runs: 4, extras: 0, extraType: 'none', isLegal: true, isWicket: false, wicketType: null };
    case 'six':
      return { runs: 6, extras: 0, extraType: 'none', isLegal: true, isWicket: false, wicketType: null };
    case 'wide':
      // Wides do not count as a legal ball; one penalty run is added.
      return { runs: 0, extras: 1, extraType: 'wide', isLegal: false, isWicket: false, wicketType: null };
    case 'no-ball':
      // The batter may score off a no-ball, plus one penalty run. Not a legal ball.
      return { runs: int(5, rng), extras: 1, extraType: 'no-ball', isLegal: false, isWicket: false, wicketType: null };
    case 'wicket':
      return {
        runs: 0,
        extras: 0,
        extraType: 'none',
        isLegal: true,
        isWicket: true,
        wicketType: WICKET_TYPES[int(WICKET_TYPES.length, rng)],
      };
    default:
      return { runs: 0, extras: 0, extraType: 'none', isLegal: true, isWicket: false, wicketType: null };
  }
}
