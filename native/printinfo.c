/* printinfo: what a printer can do that Electron can't say. File > Print
   (app/js/print.js) asks it, through electron/printinfo.js, for a printer's
   papers and, for each, the margins the printer can't print in.

     printinfo info "<printer name>"

   writes one line of JSON to stdout:

     { "papers": [ { "id": 9, "name": "A4", "w": 595.28, "h": 841.89,
                     "l": 12.2, "t": 12.2, "r": 12.2, "b": 12.2 }, ... ],
       "default": 9 }

   Sizes are points, the paper held portrait; l t r b are the margins on its
   left, top, right and bottom. id is the system's own number for the paper
   (Windows' DMPAPER_*; on Linux the index in the printer's list). On failure it
   writes { "error": "..." } and exits 1.

   Windows: winspool's DeviceCapabilities for the papers, then an information
   context per paper for GetDeviceCaps (PHYSICALOFFSET, HORZRES, PHYSICALWIDTH).
   Linux and macOS: CUPS, cupsGetDestMediaByIndex, whose margins come from the
   driver. Build with native/build.cmd (Windows) or native/build.sh. */

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* ---------- JSON output ---------- */

static void json_string(const char *s) {
  putchar('"');
  for (const unsigned char *p = (const unsigned char *)s; *p; p++) {
    if (*p == '"' || *p == '\\') { putchar('\\'); putchar(*p); }
    else if (*p < 0x20) printf("\\u%04x", *p);
    else putchar(*p);
  }
  putchar('"');
}

static double round2(double v) { return (double)(long long)(v * 100 + (v < 0 ? -0.5 : 0.5)) / 100; }

static int papers_out = 0;
static void paper(long id, const char *name, double w, double h, double l, double t, double r, double b) {
  if (w <= 0 || h <= 0) return;
  if (w > h) { /* held portrait: turning it turns the margins too */
    double s = w; w = h; h = s;
    double ol = l, ot = t, or_ = r, ob = b;
    l = ot; t = or_; r = ob; b = ol;
  }
  if (l < 0) l = 0;
  if (t < 0) t = 0;
  if (r < 0) r = 0;
  if (b < 0) b = 0;
  printf("%s{\"id\":%ld,\"name\":", papers_out++ ? "," : "", id);
  json_string(name);
  printf(",\"w\":%g,\"h\":%g,\"l\":%g,\"t\":%g,\"r\":%g,\"b\":%g}", round2(w), round2(h), round2(l), round2(t), round2(r), round2(b));
}

static int fail(const char *message) {
  printf("{\"error\":");
  json_string(message);
  printf("}\n");
  return 1;
}

#ifdef _WIN32
/* ---------- Windows ---------- */

#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <winspool.h>

static char *utf8(const wchar_t *w) {
  int n = WideCharToMultiByte(CP_UTF8, 0, w, -1, NULL, 0, NULL, NULL);
  char *s = malloc(n > 0 ? n : 1);
  if (!s) exit(fail("out of memory"));
  if (n <= 0) { s[0] = 0; return s; }
  WideCharToMultiByte(CP_UTF8, 0, w, -1, s, n, NULL, NULL);
  return s;
}

int wmain(int argc, wchar_t **argv) {
  if (argc != 3 || wcscmp(argv[1], L"info")) return fail("usage: printinfo info <printer>");
  const wchar_t *name = argv[2];
  HANDLE printer;
  if (!OpenPrinterW((LPWSTR)name, &printer, NULL)) return fail("no such printer");
  /* The printer's own settings, to change the paper in. */
  LONG size = DocumentPropertiesW(NULL, printer, (LPWSTR)name, NULL, NULL, 0);
  if (size <= 0) { ClosePrinter(printer); return fail("the printer has no settings"); }
  DEVMODEW *dm = malloc(size);
  if (!dm || DocumentPropertiesW(NULL, printer, (LPWSTR)name, dm, NULL, DM_OUT_BUFFER) != IDOK) { ClosePrinter(printer); return fail("the printer's settings could not be read"); }
  ClosePrinter(printer);
  short defaultPaper = (dm->dmFields & DM_PAPERSIZE) ? dm->dmPaperSize : 0;

  int n = DeviceCapabilitiesW(name, NULL, DC_PAPERS, NULL, NULL);
  if (n <= 0) return fail("the printer lists no papers");
  if (n > 500) n = 500;
  WORD *ids = calloc(n, sizeof(WORD));
  POINT *sizes = calloc(n, sizeof(POINT));      /* tenths of a millimetre */
  wchar_t *names = calloc((size_t)n * 64 + 1, sizeof(wchar_t));
  if (!ids || !sizes || !names) return fail("out of memory");
  DeviceCapabilitiesW(name, NULL, DC_PAPERS, (LPWSTR)ids, NULL);
  DeviceCapabilitiesW(name, NULL, DC_PAPERSIZE, (LPWSTR)sizes, NULL);
  DeviceCapabilitiesW(name, NULL, DC_PAPERNAMES, names, NULL);

  printf("{\"papers\":[");
  for (int i = 0; i < n; i++) {
    wchar_t label[65];
    memcpy(label, names + (size_t)i * 64, 64 * sizeof(wchar_t));
    label[64] = 0;
    double w = sizes[i].x / 254.0 * 72, h = sizes[i].y / 254.0 * 72;
    double l = 0, t = 0, r = 0, b = 0;
    /* Where this paper can be printed: ask with it chosen, held portrait. */
    dm->dmFields |= DM_PAPERSIZE | DM_ORIENTATION;
    dm->dmFields &= ~(DM_PAPERLENGTH | DM_PAPERWIDTH | DM_FORMNAME);
    dm->dmPaperSize = (short)ids[i];
    dm->dmOrientation = DMORIENT_PORTRAIT;
    HDC ic = CreateICW(NULL, name, NULL, dm);
    if (ic) {
      double dx = GetDeviceCaps(ic, LOGPIXELSX), dy = GetDeviceCaps(ic, LOGPIXELSY);
      double pw = GetDeviceCaps(ic, PHYSICALWIDTH), ph = GetDeviceCaps(ic, PHYSICALHEIGHT);
      double ox = GetDeviceCaps(ic, PHYSICALOFFSETX), oy = GetDeviceCaps(ic, PHYSICALOFFSETY);
      double hr = GetDeviceCaps(ic, HORZRES), vr = GetDeviceCaps(ic, VERTRES);
      if (dx > 0 && dy > 0 && pw > 0 && ph > 0) {
        l = ox / dx * 72; t = oy / dy * 72;
        r = (pw - ox - hr) / dx * 72; b = (ph - oy - vr) / dy * 72;
      }
      DeleteDC(ic);
    }
    char *s = utf8(label);
    paper(ids[i], s, w, h, l, t, r, b);
    free(s);
  }
  printf("],\"default\":%d}\n", defaultPaper);
  return 0;
}

#else
/* ---------- Linux and macOS (CUPS) ---------- */

#include <cups/cups.h>

int main(int argc, char **argv) {
  if (argc != 3 || strcmp(argv[1], "info")) return fail("usage: printinfo info <printer>");
  cups_dest_t *dest = cupsGetNamedDest(CUPS_HTTP_DEFAULT, argv[2], NULL);
  if (!dest) return fail("no such printer");
  cups_dinfo_t *info = cupsCopyDestInfo(CUPS_HTTP_DEFAULT, dest);
  if (!info) { cupsFreeDests(1, dest); return fail("the printer's settings could not be read"); }
  int n = cupsGetDestMediaCount(CUPS_HTTP_DEFAULT, dest, info, 0), def = -1;
  cups_size_t dflt, size;
  int hasDefault = cupsGetDestMediaDefault(CUPS_HTTP_DEFAULT, dest, info, 0, &dflt);
  printf("{\"papers\":[");
  /* hundredths of a millimetre */
  const double k = 72 / 2540.0;
  for (int i = 0; i < n && i < 500; i++) {
    if (!cupsGetDestMediaByIndex(CUPS_HTTP_DEFAULT, dest, info, i, 0, &size)) continue;
    const char *label = cupsLocalizeDestMedia(CUPS_HTTP_DEFAULT, dest, info, 0, &size);
    if (hasDefault && !strcmp(size.media, dflt.media)) def = i;
    paper(i, label ? label : size.media, size.width * k, size.length * k, size.left * k, size.top * k, size.right * k, size.bottom * k);
  }
  printf("],\"default\":%d}\n", def);
  cupsFreeDestInfo(info);
  cupsFreeDests(1, dest);
  return 0;
}
#endif
