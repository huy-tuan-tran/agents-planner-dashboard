// A count and its noun: "1 file", "2 files".

/** `shown` is the number as written when it is not the plain count (a localised one). */
export const plural = (count: number, one: string, many = `${one}s`, shown: string | number = count): string => `${shown} ${count === 1 ? one : many}`;
