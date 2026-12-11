// The flags and label kinds of the code flow analysis (flow.js), on their own so that the modules flow.js uses
// (the table search, D166) can read them without importing flow.js back.

export const F_START = 1;  // an instruction starts here
export const F_CODE = 2;   // a byte of a traced instruction
export const F_DATA = 4;   // referenced as data
export const F_BAD = 8;    // a path ran into an invalid encoding / a conflict here
export const F_USER = 16;  // the user marked it as data (D111): never traced

// label kinds, by rank
export const L_DATA = 1;
export const L_LOC = 2;
export const L_SUB = 3;
export const L_ENTRY = 4;
