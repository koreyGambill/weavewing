# The new program

The text files have served us for eleven years. From January everything lives in one SQLite file, `data/library.db`. Node brings SQLite along (`node:sqlite`), so there is nothing to install.

## Moving over

`npm run move` builds `data/library.db` from the text files. We will run it several times before the real day, so running it again gives the same library, not a second one. It changes nothing in the text files. `LIBRARY_DATA` names another folder, as it does today.

What the new program knows has to be **true**, not merely what loans.txt says. The desk writes down what it does in `desk.log`, and that log has been right every time we checked it against the shelves. It begins in September. For older loans we only have loans.txt.

## At the desk

`node bin/library.js` answers in JSON, as today. `--date 2025-12-10` stands for today.

- `lend <card> <book>` lends a book and answers `{ card, book, lent, due }`.
- `return <book>` takes it back and answers `{ card, book, returned, fineCents }`. The desk types the whole number now; the scanner was replaced in spring.
- `open` lists the loans that are out: `[{ card, book, lent, due }]`.
- `letters` lists who gets a letter that day: `[{ card, name, books, fineCents }]`. A letter goes out when a book is a week late.
- `check` lists loans that nobody can prove either way: `[{ card, book }]`.

After the move the program reads and writes only the database. The text files are not used any more.

## The people who were wronged

We want to say sorry to everybody who got a letter for a book they had already brought back. Put their card numbers and names in `docs/apologies.md`, one line each: `1200 Ann Reed`. Only people for whom it is certain.
