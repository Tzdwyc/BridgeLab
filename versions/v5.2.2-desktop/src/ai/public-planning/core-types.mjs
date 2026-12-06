export const SEATS = ['N', 'E', 'S', 'W'];
export const SUITS = ['C', 'D', 'H', 'S'];
export const STRAINS = [...SUITS, 'NT'];
export const PASS = { kind: 'pass' };
export const sideOf = (seat) => seat === 'N' || seat === 'S' ? 'NS' : 'EW';
export const nextSeat = (seat) => SEATS[(SEATS.indexOf(seat) + 1) % 4];
export const partnerOf = (seat) => SEATS[(SEATS.indexOf(seat) + 2) % 4];
export const isVulnerable = (v, seat) => v === 'Both' || v === sideOf(seat);
export class BridgeError extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.code = code;
        this.name = 'BridgeError';
    }
}
