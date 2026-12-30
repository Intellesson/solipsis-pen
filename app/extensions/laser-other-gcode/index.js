// Other G-code Lasers: a kind of board (plain.js) for Laser Connection.
import { addLanguage } from '/ext/laser-connection/index.js';
import { plain } from './plain.js';

export function activate(api) { addLanguage(api, plain); }
