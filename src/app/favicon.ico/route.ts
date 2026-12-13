// Browsers ask for /favicon.ico whatever the page says. The icon is drawn in src/app/icon.tsx; send them
// there, so the request doesn't fall through to the market pages and come back as a 404.
export function GET(request: Request) {
  return Response.redirect(new URL("/icon", request.url), 308);
}
