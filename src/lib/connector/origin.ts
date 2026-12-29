/** The address the person has Kairen open at, in a page: the routes read it from the request itself. */
export function requestOrigin(headers: Pick<Headers, "get">): string {
  const host = headers.get("x-forwarded-host") ?? headers.get("host") ?? "localhost";
  const protocol = headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ?? "https";
  return new URL(`${protocol}://${host}`).origin;
}
