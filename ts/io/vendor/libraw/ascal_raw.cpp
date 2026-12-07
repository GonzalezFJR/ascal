// Camera raw decoding for ascal (ts/io/src/raw.ts), with LibRaw 0.22.1 as bundled in rawpy 0.27.1.
//
// ar_process() does what ascal.detect.load_gray does with rawpy:
//   rawpy.imread(path).postprocess(gamma=(1, 1), no_auto_bright=True, output_bps=16, use_camera_wb=False,
//                                  user_wb=[1, 1, 1, 1], demosaic_algorithm=LINEAR, output_color=raw)
// and keeps the green channel (index 1). The LibRaw parameters are the ones rawpy's Params() and apply_params() set
// for that call, every other rawpy default included. Errors are reported as rawpy's handle_error() does: a non-zero
// return code, or a non-zero LibRaw error_count() after any step.
#include <cstdio>
#include <cstdlib>
#include <cstring>

#include "libraw/libraw.h"

static unsigned short *g_pixels = nullptr;
static int g_width = 0, g_height = 0;
static char g_error[256] = "";

static int fail(LibRaw &p, int code, const char *step) {
  if (code > 0)
    snprintf(g_error, sizeof g_error, "%s: %s (errno %d)", step, strerror(code), code);
  else if (code < 0)
    snprintf(g_error, sizeof g_error, "%s: %s", step, p.strerror(code));
  else
    snprintf(g_error, sizeof g_error, "%s: Data error or unsupported file format", step);
  return code ? code : -1;
}

static void apply_params(LibRaw &raw) {
  libraw_output_params_t *p = &raw.imgdata.params;
  p->user_qual = 0;  // DemosaicAlgorithm.LINEAR
  p->half_size = 0;
  p->four_color_rgb = 0;
  p->dcb_iterations = 0;
  p->dcb_enhance_fl = 0;
  p->fbdd_noiserd = 0;
  p->threshold = 0.0f;
  p->med_passes = 0;
  p->use_camera_wb = 0;
  p->use_auto_wb = 0;
  for (int i = 0; i < 4; i++) p->user_mul[i] = 1.0f;
  p->output_color = 0;  // ColorSpace.raw
  p->output_bps = 16;
  p->user_flip = -1;
  p->user_black = -1;
  p->user_sat = -1;
  p->no_auto_bright = 1;
  p->no_auto_scale = 0;
  p->auto_bright_thr = LIBRAW_DEFAULT_AUTO_BRIGHTNESS_THRESHOLD;
  p->adjust_maximum_thr = 0.75f;
  p->bright = 1.0f;
  p->highlight = 0;  // HighlightMode.Clip
  p->exp_correc = -1;
  p->exp_shift = 1.0f;
  p->exp_preser = 0.0f;
  p->bad_pixels = nullptr;
  p->gamm[0] = 1.0 / 1;  // rawpy stores (1 / gamma[0], gamma[1])
  p->gamm[1] = 1;
  p->aber[0] = 1;
  p->aber[2] = 1;
}

extern "C" {

void ar_free() {
  free(g_pixels);
  g_pixels = nullptr;
  g_width = g_height = 0;
}

int ar_process(const unsigned char *data, int size) {
  ar_free();
  g_error[0] = 0;
  LibRaw *raw = new LibRaw();
  int rc = raw->open_buffer(data, (size_t)size);
  if (rc != 0 || raw->error_count() > 0) {
    rc = fail(*raw, rc, "open");
    delete raw;
    return rc;
  }
  rc = raw->unpack();
  if (rc != 0 || raw->error_count() > 0) {
    rc = fail(*raw, rc, "unpack");
    delete raw;
    return rc;
  }
  apply_params(*raw);
  rc = raw->dcraw_process();
  if (rc != 0 || raw->error_count() > 0) {
    rc = fail(*raw, rc, "dcraw_process");
    delete raw;
    return rc;
  }
  int err = 0;
  libraw_processed_image_t *img = raw->dcraw_make_mem_image(&err);
  if (!img || err != 0) {
    rc = fail(*raw, err ? err : -1, "dcraw_make_mem_image");
    if (img) LibRaw::dcraw_clear_mem(img);
    delete raw;
    return rc;
  }
  if (img->type != LIBRAW_IMAGE_BITMAP || img->bits != 16 || img->colors < 2) {
    snprintf(g_error, sizeof g_error, "unexpected processed image (type %d, %d bits, %d colours)", (int)img->type,
             (int)img->bits, (int)img->colors);
    LibRaw::dcraw_clear_mem(img);
    delete raw;
    return -1;
  }
  const size_t n = (size_t)img->width * img->height;
  g_pixels = (unsigned short *)malloc(n * sizeof(unsigned short));
  if (!g_pixels) {
    snprintf(g_error, sizeof g_error, "out of memory");
    LibRaw::dcraw_clear_mem(img);
    delete raw;
    return -1;
  }
  const unsigned short *src = (const unsigned short *)img->data;
  for (size_t i = 0; i < n; i++) g_pixels[i] = src[i * img->colors + 1];
  g_width = img->width;
  g_height = img->height;
  LibRaw::dcraw_clear_mem(img);
  delete raw;
  return 0;
}

const char *ar_error() { return g_error; }
unsigned short *ar_pixels() { return g_pixels; }
int ar_width() { return g_width; }
int ar_height() { return g_height; }
const char *ar_version() { return LibRaw::version(); }
}
