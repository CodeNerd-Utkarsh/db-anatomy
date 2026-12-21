// The bundled sample databases. Used by `npm run samples` and by "reset to sample" (FR-STO-6).
import { buildLibrary } from './library.js';
import { buildSchool } from './school.js';
import { buildShop } from './shop.js';

/** name → function that builds { relational, document } */
export const SAMPLES = { library: buildLibrary, shop: buildShop, school: buildSchool };
