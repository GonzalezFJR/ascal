/*
 * Minimal libjpeg-turbo decoder (and display-image encoder) for ascal (TS port): decodes a JPEG as cv2.imread(path, IMREAD_UNCHANGED) does,
 * that is libjpeg's defaults (JDCT_ISLOW, fancy upsampling), 3 channels for colour images (RGB order here; OpenCV
 * asks for BGR, the values are the same) and 1 channel for greyscale images. No EXIF rotation.
 */
#include <setjmp.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include <emscripten/emscripten.h>

#include "jpeglib.h"

struct ascal_err {
  struct jpeg_error_mgr pub;
  jmp_buf jb;
};

static char last_error[JMSG_LENGTH_MAX];
static unsigned char *out_pixels = NULL;
static int out_width = 0, out_height = 0, out_channels = 0;

static void on_error(j_common_ptr cinfo) {
  struct ascal_err *e = (struct ascal_err *)cinfo->err;
  (*cinfo->err->format_message)(cinfo, last_error);
  longjmp(e->jb, 1);
}

static void on_message(j_common_ptr cinfo) { (void)cinfo; /* warnings: decoding continues, as in OpenCV */ }

EMSCRIPTEN_KEEPALIVE const char *aj_error(void) { return last_error; }
EMSCRIPTEN_KEEPALIVE unsigned char *aj_pixels(void) { return out_pixels; }
EMSCRIPTEN_KEEPALIVE int aj_width(void) { return out_width; }
EMSCRIPTEN_KEEPALIVE int aj_height(void) { return out_height; }
EMSCRIPTEN_KEEPALIVE int aj_channels(void) { return out_channels; }

EMSCRIPTEN_KEEPALIVE void aj_free(void) {
  free(out_pixels);
  out_pixels = NULL;
  out_width = out_height = out_channels = 0;
}

/* Returns 0 on success, -1 on error (message in aj_error()). */
EMSCRIPTEN_KEEPALIVE int aj_decode(const unsigned char *data, unsigned long size) {
  struct jpeg_decompress_struct cinfo;
  struct ascal_err jerr;
  aj_free();
  last_error[0] = 0;
  cinfo.err = jpeg_std_error(&jerr.pub);
  jerr.pub.error_exit = on_error;
  jerr.pub.output_message = on_message;
  if (setjmp(jerr.jb)) {
    jpeg_destroy_decompress(&cinfo);
    aj_free();
    return -1;
  }
  jpeg_create_decompress(&cinfo);
  jpeg_mem_src(&cinfo, data, size);
  jpeg_read_header(&cinfo, TRUE);
  if (cinfo.num_components == 4) {
    strcpy(last_error, "CMYK/YCCK JPEG is not supported");
    jpeg_destroy_decompress(&cinfo);
    return -1;
  }
  cinfo.out_color_space = cinfo.num_components > 1 ? JCS_RGB : JCS_GRAYSCALE;
  jpeg_start_decompress(&cinfo);
  out_width = (int)cinfo.output_width;
  out_height = (int)cinfo.output_height;
  out_channels = cinfo.output_components;
  size_t stride = (size_t)out_width * (size_t)out_channels;
  out_pixels = (unsigned char *)malloc(stride * (size_t)out_height);
  if (!out_pixels) {
    strcpy(last_error, "out of memory");
    jpeg_destroy_decompress(&cinfo);
    return -1;
  }
  while (cinfo.output_scanline < cinfo.output_height) {
    JSAMPROW row = out_pixels + stride * cinfo.output_scanline;
    jpeg_read_scanlines(&cinfo, &row, 1);
  }
  jpeg_finish_decompress(&cinfo);
  jpeg_destroy_decompress(&cinfo);
  return 0;
}

/* ---------------------------------------------------------------------------------------------------------------
 * Encoder for the display image of the web app (8-bit RGB or grey, baseline, 4:2:0 for colour, libjpeg defaults). */

static unsigned char *enc_out = NULL;
static unsigned long enc_size = 0;

EMSCRIPTEN_KEEPALIVE unsigned char *aj_enc_out(void) { return enc_out; }
EMSCRIPTEN_KEEPALIVE unsigned long aj_enc_size(void) { return enc_size; }

EMSCRIPTEN_KEEPALIVE void aj_enc_free(void) {
  free(enc_out);
  enc_out = NULL;
  enc_size = 0;
}

/* Returns 0 on success, -1 on error (message in aj_error()); the bytes are in aj_enc_out(), aj_enc_size(). */
EMSCRIPTEN_KEEPALIVE int aj_encode(const unsigned char *pixels, int width, int height, int channels, int quality) {
  struct jpeg_compress_struct cinfo;
  struct ascal_err jerr;
  aj_enc_free();
  last_error[0] = 0;
  cinfo.err = jpeg_std_error(&jerr.pub);
  jerr.pub.error_exit = on_error;
  jerr.pub.output_message = on_message;
  if (setjmp(jerr.jb)) {
    jpeg_destroy_compress(&cinfo);
    aj_enc_free();
    return -1;
  }
  jpeg_create_compress(&cinfo);
  jpeg_mem_dest(&cinfo, &enc_out, &enc_size);
  cinfo.image_width = (JDIMENSION)width;
  cinfo.image_height = (JDIMENSION)height;
  cinfo.input_components = channels;
  cinfo.in_color_space = channels == 3 ? JCS_RGB : JCS_GRAYSCALE;
  jpeg_set_defaults(&cinfo);
  jpeg_set_quality(&cinfo, quality, TRUE);
  jpeg_start_compress(&cinfo, TRUE);
  size_t stride = (size_t)width * (size_t)channels;
  while (cinfo.next_scanline < cinfo.image_height) {
    JSAMPROW row = (JSAMPROW)(pixels + stride * cinfo.next_scanline);
    jpeg_write_scanlines(&cinfo, &row, 1);
  }
  jpeg_finish_compress(&cinfo);
  jpeg_destroy_compress(&cinfo);
  return 0;
}
