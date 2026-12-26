# Filtering Your Items

You can search your <Abode /> in two ways:

- **Natural language** — Just type what you're looking for (e.g., "beach sunset photos"), we'll do our best to find what you're looking for — it searches titles, descriptions, the text of your notes and the tags you've added yourself
- **Filters** — Use `@` syntax for precise control (e.g., `@tag:landscape @source:instagram`)
- **Exact phrases** — Wrap text in quotes (e.g., `"on the equality of all things"`) to only find items containing exactly that text, ignoring case. It's matched against titles, descriptions, notes (including a note's body), tags and any text read from images and scanned pages. Mix it with plain words and filters as usual

Type `@` in the search box to see available filters.

## Filter Syntax

Filters use the format `@type:value`. For example:

- `@tag:landscape` — items tagged "landscape"
- `@source:instagram` — items from Instagram
- `@date:2024-01-15` — items from a specific date

## Filter Types

The "Stacks" column indicates whether you can add multiple filters of the same type. When stacking is allowed, each filter creates an [AND condition](#and-multiple-filters). All filter types support [OR via pipes](#or-pipe-syntax) (`|`).

<FilterTypesTable />

## Combining Filters

### AND (Multiple Filters)

Add multiple filters to require all conditions. Each filter chip represents an AND condition.

**Example:** `@tag:nature` + `@tag:sunset` finds items that have _both_ the "nature" AND "sunset" tags.

### OR (Pipe Syntax)

Use the pipe character `|` within a single filter value to match any of the options.

**Example:** `@source:instagram|camera-roll` finds items from Instagram OR Camera Roll.

This is especially useful for single-value fields like Type, Source, and Date where you can only have one filter at a time.

## Date Filters

Date filters support special operators:

- `@date:2024-01-15` — exact date
- `@date:>2024-01-15` — after this date
- `@date:<2024-01-15` — before this date
- `@date:2024-01-01..2024-01-31` — date range

The date is when you finished a book, when a photo was taken, or when you saved anything else (or a book or photo without that date). If you only gave a book's month or year, it counts as the first day of it, so a book finished in "2024" is dated 1 January 2024.

## Negating Filters

Prefix a filter with `-` to exclude items matching that filter.

**Example:** `-@tag:private` excludes items tagged "private".

## Order of Results

When you use only filters, results are newest first: books by the date you finished them, photos by the date they were taken, and everything else (or a book or photo without that date) by when you saved it. A color search by hex code starts with the closest colors. When you type words, the best matches come first.

## Hiding Types From Home

To keep a type of item without seeing it on your home grid, like scanned documents, go to **Settings → Home feed** and click **Hide a type**, or right-click one of your own items of that type and untick **Show … on home**. Hidden items stay saved: search and rooms still show them.

While something is hidden and you aren't searching, an eye icon with a count sits at the right of the search bar. Click it, then **Show them** to search for the hidden items, or **Edit** to change what's hidden.

When you save an item that won't show where you are, because home hides its type or your search doesn't match it, it's saved in the background and the confirmation says so. Click **View** to open it.

## Tips

- Type `@` and start typing to filter the list of available filter types
- Use keyboard navigation: Arrow keys to select, Enter or Tab to confirm
- Press Backspace on an empty search to remove the last filter chip
- Single-value filters (Type, Source, Date) will replace existing filters of the same type
