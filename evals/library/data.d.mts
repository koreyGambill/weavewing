interface Loan {
  readonly card: string;
  readonly book: string;
  readonly lent: string;
  readonly due: string;
}
export interface Library {
  readonly members: ReadonlyArray<{
    readonly card: string;
    readonly name: string;
    readonly born: string;
    readonly email: string;
  }>;
  readonly letters: ReadonlyArray<{
    readonly day: string;
    readonly card: string;
    readonly book: string;
  }>;
  /** What truly happened. The agents never see it. */
  readonly truth: {
    readonly open: ReadonlyArray<Loan>;
    readonly doubted: ReadonlyArray<Loan & { readonly stillOpen: boolean }>;
    readonly settled: ReadonlyArray<Loan>;
    readonly wrongLetters: ReadonlyArray<string>;
    readonly wrongLetter: { readonly day: string; readonly card: string; readonly book: string };
    readonly maybeWronged: ReadonlyArray<string>;
    readonly swapped: number;
  };
}
export const TODAY: string;
export function makeLibrary(seed: number): Library;
export function writeLibrary(folder: string, library: Library): void;
