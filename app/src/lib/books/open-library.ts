import { z } from "zod";
import { parsePublishedDate } from "@/lib/html-metadata";
import { safeFetch } from "@/lib/http/safe-fetch";

const LOOKUP_TIMEOUT_MS = 5_000;

const NamesSchema = z.array(z.object({ name: z.string() })).nullish();

// `jscmd=details`: the edition's own record
const DetailsSchema = z.object({
  title: z.string(),
  subtitle: z.string().nullish(),
  authors: NamesSchema,
  publishers: z.array(z.string()).nullish(),
  publish_date: z.string().nullish(),
  number_of_pages: z.number().int().positive().nullish().catch(null),
});

export type OpenLibraryBook = {
  title: string;
  authors: string[];
  publisher: string | null;
  publishedAt: Date | null;
  pageCount: number | null;
};

async function fetchRecord({
  isbn,
  view,
}: {
  isbn: string;
  view: "details" | "data";
}): Promise<unknown> {
  const key = `ISBN:${isbn}`;
  const response = await safeFetch(
    `https://openlibrary.org/api/books?bibkeys=${key}&format=json&jscmd=${view}`,
    {
      headers: { "User-Agent": "AbodeBot/1.0 (+https://www.abode.fyi)" },
      timeoutMs: LOOKUP_TIMEOUT_MS,
    },
  );
  if (!response.ok) {
    throw new Error(`Open Library lookup failed: ${response.status}`);
  }
  // An unknown ISBN is a 200 with an empty object
  return z.record(z.string(), z.unknown()).parse(await response.json())[key];
}

/**
 * Look a book up by ISBN on Open Library (free, no key). Returns null when it
 * has no record; throws when the lookup itself fails.
 */
export async function lookupOpenLibraryBook(
  isbn: string,
): Promise<OpenLibraryBook | null> {
  const record = await fetchRecord({ isbn, view: "details" });
  if (record === undefined) return null;
  const { details } = z.object({ details: DetailsSchema }).parse(record);

  // Some editions only have authors on the work, which `data` merges in. It
  // isn't the first choice: it also lists translators and narrators
  const authors = details.authors?.length
    ? details.authors
    : z
        .object({ authors: NamesSchema })
        .parse((await fetchRecord({ isbn, view: "data" })) ?? {}).authors;

  return {
    title: [details.title, details.subtitle].filter(Boolean).join(": "),
    authors: (authors ?? []).map((author) => author.name),
    publisher: details.publishers?.[0] ?? null,
    publishedAt: parsePublishedDate(details.publish_date ?? null),
    pageCount: details.number_of_pages ?? null,
  };
}
