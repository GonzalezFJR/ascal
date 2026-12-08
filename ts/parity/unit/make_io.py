"""Synthetic input files and what ascal reads from them, for the @ascal/io unit tests (PLAN.md Phase 4).

    ts/parity/.venv/bin/python ts/parity/unit/make_io.py

Writes small files to ts/parity/unit/files/ and the expected values to ts/parity/unit/expected/io.json.gz (both
committed; all files are synthetic).
"""
import gzip
import hashlib
import io
import json
import shutil
import struct
import zlib
from datetime import datetime, timezone
from pathlib import Path

import cv2
import numpy as np
from astropy.io import fits
from PIL import Image

from ascal.detect import frame_time, read_exif, read_image

HERE = Path(__file__).resolve().parent
FILES = HERE / "files"
OUT = HERE / "expected"
W, H = 23, 17


def f(v):
    v = float(v)
    return "nan" if v != v else ("inf" if v == float("inf") else "-inf" if v == -float("inf") else v)


def plane(path):
    g = read_image(path)
    return {"shape": list(g.shape), "sha256": hashlib.sha256(np.ascontiguousarray(g, np.float32).tobytes()).hexdigest(),
            "values": [f(v) for v in g.ravel()] if g.size <= 5000 else None}


def rng_img(rng, shape, dtype, hi):
    return rng.integers(0, hi, shape, endpoint=True).astype(dtype)


def adam7_png(path, rows, ctype, depth):
    """Interlaced PNG writer (Pillow and OpenCV only write non-interlaced files). rows: uint8 array H x (W*spp)."""
    h = rows.shape[0]
    spp = {0: 1, 2: 3, 4: 2, 6: 4}[ctype]
    w = rows.shape[1] // spp // (depth // 8)
    px = rows.reshape(h, w, -1)
    raw = b""
    bpp = spp * depth // 8
    k = 0
    for x0, y0, dx, dy in ((0, 0, 8, 8), (4, 0, 8, 8), (0, 4, 4, 8), (2, 0, 4, 4), (0, 2, 2, 4), (1, 0, 2, 2), (0, 1, 1, 2)):
        sub = px[y0::dy, x0::dx]
        if sub.size == 0:
            continue
        for r in sub:
            b = r.ravel().astype(np.int16)
            if k % 2:  # Sub filter on every other row
                prev = np.concatenate([np.zeros(bpp, np.int16), b[:-bpp]])
                raw += b"\x01" + ((b - prev) % 256).astype(np.uint8).tobytes()
            else:
                raw += b"\x00" + b.astype(np.uint8).tobytes()
            k += 1
    def chunk(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    ihdr = struct.pack(">IIBBBBB", w, h, depth, ctype, 0, 0, 1)
    data = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")
    path.write_bytes(data)


def png_cases(rng):
    out = []
    def add(name, fn):
        p = FILES / name
        fn(p)
        out.append({"file": name, "expected": plane(p)})
    add("gray8.png", lambda p: cv2.imwrite(str(p), rng_img(rng, (H, W), np.uint8, 255)))
    add("gray16.png", lambda p: cv2.imwrite(str(p), rng_img(rng, (H, W), np.uint16, 65535)))
    add("bgr8.png", lambda p: cv2.imwrite(str(p), rng_img(rng, (H, W, 3), np.uint8, 255)))
    add("bgra8.png", lambda p: cv2.imwrite(str(p), rng_img(rng, (H, W, 4), np.uint8, 255)))
    add("bgr16.png", lambda p: cv2.imwrite(str(p), rng_img(rng, (H, W, 3), np.uint16, 65535)))
    add("bgra16.png", lambda p: cv2.imwrite(str(p), rng_img(rng, (H, W, 4), np.uint16, 65535)))
    add("bilevel.png", lambda p: Image.fromarray(rng_img(rng, (H, W), np.uint8, 1).astype(bool)).save(p))
    add("gray4.png", lambda p: Image.fromarray(rng_img(rng, (H, W), np.uint8, 255)).save(p, bits=4))
    pal = Image.fromarray(rng_img(rng, (H, W, 3), np.uint8, 255)).convert("P", palette=Image.ADAPTIVE, colors=37)
    add("palette.png", lambda p: pal.save(p))
    add("palette_trns.png", lambda p: pal.save(p, transparency=5))
    add("la.png", lambda p: Image.fromarray(rng_img(rng, (H, W, 2), np.uint8, 255), "LA").save(p))
    add("rgb_trns.png", lambda p: Image.fromarray(rng_img(rng, (H, W, 3), np.uint8, 255)).save(p, transparency=(1, 2, 3)))
    add("interlaced_rgb.png", lambda p: adam7_png(p, rng_img(rng, (H, W * 3), np.uint8, 255), 2, 8))
    add("interlaced_gray16.png", lambda p: adam7_png(p, rng_img(rng, (H, W * 2), np.uint8, 255), 0, 16))
    return out


def tiff_cases(rng):
    out = []
    def add(name, fn):
        p = FILES / name
        fn(p)
        out.append({"file": name, "expected": plane(p)})
    g8 = rng_img(rng, (H, W), np.uint8, 255)
    rgb8 = rng_img(rng, (H, W, 3), np.uint8, 255)
    g16 = rng_img(rng, (H, W), np.uint16, 65535)
    for comp in ("raw", "tiff_lzw", "tiff_deflate", "packbits"):
        add(f"gray8_{comp}.tif", lambda p, c=comp: Image.fromarray(g8).save(p, compression=c))
        add(f"rgb8_{comp}.tif", lambda p, c=comp: Image.fromarray(rgb8).save(p, compression=c))
    add("gray16_raw.tif", lambda p: Image.fromarray(g16).save(p, compression="raw"))
    add("gray16_deflate.tif", lambda p: Image.fromarray(g16).save(p, compression="tiff_deflate"))
    add("rgba8.tif", lambda p: Image.fromarray(rng_img(rng, (H, W, 4), np.uint8, 255), "RGBA").save(p))
    add("bgr16_cv.tif", lambda p: cv2.imwrite(str(p), rng_img(rng, (H, W, 3), np.uint16, 65535)))
    add("gray16_cv.tif", lambda p: cv2.imwrite(str(p), g16))
    add("bgr8_cv.tif", lambda p: cv2.imwrite(str(p), rgb8))
    add("float32_cv.tif", lambda p: cv2.imwrite(str(p), rng.normal(100, 30, (H, W)).astype(np.float32)))
    return out


def jpeg_cases(rng):
    out = []
    yy, xx = np.mgrid[0:61, 0:83]
    base = np.stack([(xx * 3) % 256, (yy * 4) % 256, (xx + yy) % 256], -1).astype(np.uint8)
    base = np.clip(base.astype(int) + rng.integers(-20, 20, base.shape), 0, 255).astype(np.uint8)
    for name, kw in (("q90_420.jpg", dict(quality=90)), ("q75_422.jpg", dict(quality=75, subsampling=1)),
                     ("q95_444.jpg", dict(quality=95, subsampling=0)), ("progressive.jpg", dict(quality=85, progressive=True)),
                     ("restart.jpg", dict(quality=80, restart_marker_blocks=3))):
        p = FILES / name
        Image.fromarray(base).save(p, **kw)
        out.append({"file": name, "expected": plane(p)})
    p = FILES / "gray.jpg"
    Image.fromarray(base[..., 0]).save(p, quality=88)
    out.append({"file": "gray.jpg", "expected": plane(p)})
    return out


def fits_cases(rng):
    out = []
    def add(name, hdul, gz=False):
        p = FILES / name
        bio = io.BytesIO()
        hdul.writeto(bio)
        data = bio.getvalue()
        p.write_bytes(gzip.compress(data, mtime=0) if gz else data)
        exp = plane(p)
        from ascal.detect import fits_time
        t, e = fits_time(p)
        out.append({"file": name, "expected": exp, "time": t.isoformat() if t else None, "tz": bool(t and t.tzinfo),
                    "exposure": e})
    a = rng.normal(1000, 50, (H, W))
    def hdr(**kw):
        h = fits.Header()
        for k, v in kw.items():
            h[k.replace("_", "-") if k in ("DATE_OBS", "TIME_OBS") else k] = v
        return h
    add("f32.fits", fits.HDUList([fits.PrimaryHDU(a.astype(np.float32), header=hdr(DATE_OBS="2024-01-02T03:04:05.25", EXPTIME=30.0))]))
    add("f64.fits", fits.HDUList([fits.PrimaryHDU(a, header=hdr(DATE_OBS="2024-01-02", TIME_OBS="22:59:59.5", EXPOSURE=12))]))
    add("u8.fits", fits.HDUList([fits.PrimaryHDU(rng_img(rng, (H, W), np.uint8, 255), header=hdr(DATE_OBS="2024-03-04T05:06:07Z"))]))
    add("i16.fits", fits.HDUList([fits.PrimaryHDU(rng_img(rng, (H, W), np.int16, 30000))]))
    add("u16.fits", fits.HDUList([fits.PrimaryHDU(rng_img(rng, (H, W), np.uint16, 65535), header=hdr(ONTIME="7.5"))]))
    add("i32.fits", fits.HDUList([fits.PrimaryHDU(rng_img(rng, (H, W), np.int32, 2**31 - 1))]))
    s16 = fits.PrimaryHDU(rng_img(rng, (H, W), np.int16, 3000), header=hdr(DATE_OBS="2024-05-06T07:08:09+02:00"))
    s16.header["BSCALE"] = 0.37
    s16.header["BZERO"] = -12.5
    s16.header["BLANK"] = 7
    s16.data[0, :5] = 7
    add("scaled16.fits", fits.HDUList([s16]))
    hd = fits.PrimaryHDU(rng_img(rng, (H, W), np.int16, 3000).astype(np.int16), do_not_scale_image_data=True)
    hd.header["BSCALE"] = 1.0
    hd.header["BZERO"] = 0.0
    hd.header["BLANK"] = 11
    hd.data[3, :] = 11
    add("blank16.fits", fits.HDUList([hd]))
    s32 = fits.PrimaryHDU(rng_img(rng, (H, W), np.int32, 10**7))
    s32.header["BSCALE"] = 1.5e-3
    s32.header["BZERO"] = 4.25
    add("scaled32.fits", fits.HDUList([s32]))
    nanf = a.astype(np.float32)
    nanf[2, 3] = np.nan
    nanf[4, 5] = np.inf
    nanf[6, 7] = -np.inf
    add("nan.fits", fits.HDUList([fits.PrimaryHDU(nanf)]))
    add("cube3.fits", fits.HDUList([fits.PrimaryHDU(rng.normal(100, 9, (3, H, W)).astype(np.float32))]))
    add("cube_last.fits", fits.HDUList([fits.PrimaryHDU(rng.normal(100, 9, (H, W, 5)).astype(np.float32))]))
    add("ext.fits", fits.HDUList([fits.PrimaryHDU(), fits.ImageHDU(a.astype(np.float32), header=hdr(DATE_OBS="2024-07-08T09:10:11.123456789"))]))
    add("gz.fits.gz", fits.HDUList([fits.PrimaryHDU(a.astype(np.float32), header=hdr(DATE_OBS="bad date", EXPTIME="n/a", EXPOSURE=4))]), gz=True)
    return out



def write_dng(path, cfa, *, pattern=(0, 1, 1, 2), bits=16, black=0, white=65535, orientation=1,
              make="Ascal", model="Synthetic", wb_neutral=None):
    """Minimal uncompressed CFA DNG (little-endian). cfa: uint16 H x W. bits 16 (uint16) or 12 (packed, MSB first)."""
    h, w = cfa.shape
    if bits == 16:
        data = cfa.astype("<u2").tobytes()
    elif bits == 12:
        a = cfa.astype(np.uint32).reshape(h, w // 2, 2)
        b = np.empty((h, w // 2, 3), np.uint8)
        b[..., 0] = a[..., 0] >> 4
        b[..., 1] = ((a[..., 0] & 15) << 4) | (a[..., 1] >> 8)
        b[..., 2] = a[..., 1] & 255
        data = b.tobytes()
    else:
        raise ValueError(bits)
    entries = []  # (tag, type, count, payload bytes)
    def add(tag, typ, vals):
        fmt = {1: "B", 2: "s", 3: "H", 4: "I", 5: "II", 10: "ii", 7: "B"}[typ]
        if typ == 2:
            payload = vals.encode() + b"\0"; count = len(payload)
        elif typ in (5, 10):
            payload = b"".join(struct.pack("<" + fmt, *v) for v in vals); count = len(vals)
        else:
            payload = struct.pack("<%d%s" % (len(vals), fmt), *vals); count = len(vals)
        entries.append((tag, typ, count, payload))
    add(254, 4, [0])
    add(256, 4, [w]); add(257, 4, [h]); add(258, 3, [bits]); add(259, 3, [1]); add(262, 3, [32803])
    add(271, 2, make); add(272, 2, model)
    add(273, 4, [0])  # patched
    add(274, 3, [orientation]); add(277, 3, [1]); add(278, 4, [h]); add(279, 4, [len(data)]); add(284, 3, [1])
    add(33421, 3, [2, 2]); add(33422, 1, list(pattern))
    add(50706, 1, [1, 4, 0, 0]); add(50707, 1, [1, 1, 0, 0])
    add(50708, 2, f"{make} {model}")
    add(50714, 4, [black]); add(50717, 4, [white])
    add(50721, 10, [(10000, 10000), (0, 10000), (0, 10000), (0, 10000), (10000, 10000), (0, 10000),
                    (0, 10000), (0, 10000), (10000, 10000)])
    add(50778, 3, [21])
    if wb_neutral:
        add(50728, 5, [(int(v * 10000), 10000) for v in wb_neutral])
    entries.sort()
    n = len(entries)
    ifd_size = 2 + 12 * n + 4
    extra_off = 8 + ifd_size
    extra = b""
    recs = []
    for tag, typ, count, payload in entries:
        if len(payload) <= 4:
            recs.append((tag, typ, count, payload.ljust(4, b"\0"), None))
        else:
            if len(extra) % 2: extra += b"\0"
            recs.append((tag, typ, count, None, extra_off + len(extra)))
            extra += payload
    if len(extra) % 2: extra += b"\0"
    data_off = extra_off + len(extra)
    out = bytearray(b"II*\0" + struct.pack("<I", 8) + struct.pack("<H", n))
    for tag, typ, count, inline, off in recs:
        if tag == 273:
            inline = struct.pack("<I", data_off)
        out += struct.pack("<HHI", tag, typ, count) + (inline if inline is not None else struct.pack("<I", off))
    out += struct.pack("<I", 0) + extra + data
    with open(path, "wb") as fh:
        fh.write(out)


def fitsz_cases(rng):
    """Tile-compressed FITS (.fz). Python's read_image does not accept the extension: the expected plane is what it
    returns when the extension is added to FITS_EXT (monkeypatched here, ascal is not changed), i.e. astropy's
    CompImageHDU data through the same scaling, cube and NaN steps."""
    import ascal.detect as det
    out = []
    saved = det.FITS_EXT
    det.FITS_EXT = saved + (".fz",)
    try:
        def add(name, data, header=None, error=None, **kw):
            p = FILES / name
            bio = io.BytesIO()
            fits.HDUList([fits.PrimaryHDU(), fits.CompImageHDU(data, header=header, **kw)]).writeto(bio)
            p.write_bytes(bio.getvalue())
            rec = {"file": name}
            if error:
                rec["error"] = error
            else:
                rec["expected"] = plane(p)
                t, e = det.fits_time(p)
                rec.update(time=t.isoformat() if t else None, tz=bool(t and t.tzinfo), exposure=e)
            out.append(rec)

        h, w = 40, 70
        ints = lambda dtype, lo, hi, shape=(h, w): rng.integers(lo, hi, shape, endpoint=True).astype(dtype)
        sky = rng.normal(1000, 30, (h, w))
        sky[5:8, 10:13] += 20000  # a bright star
        hdr = fits.Header()
        hdr["DATE-OBS"] = "2025-02-03T04:05:06.5"
        hdr["EXPTIME"] = 15.0
        add("rice_i16.fz", ints(np.int16, -3000, 30000), header=hdr, compression_type="RICE_1")
        add("rice_u16_tiles.fz", ints(np.uint16, 0, 65535), compression_type="RICE_1", tile_shape=(16, 16))
        add("rice_u8.fz", ints(np.uint8, 0, 255), compression_type="RICE_1", tile_shape=(10, 32))
        add("rice_i32.fz", ints(np.int32, -2**31 + 1, 2**31 - 1), compression_type="RICE_1")
        add("rice_smooth_i16.fz", (sky - 900).astype(np.int16), compression_type="RICE_1")
        add("gzip1_i32.fz", ints(np.int32, -10**6, 10**6), compression_type="GZIP_1", tile_shape=(7, 70))
        add("gzip2_i16.fz", ints(np.int16, -100, 100), compression_type="GZIP_2")
        add("gzip1_u8.fz", ints(np.uint8, 0, 255), compression_type="GZIP_1")
        add("nocomp_i16.fz", ints(np.int16, 0, 4000), compression_type="NOCOMPRESS")
        f = sky.astype(np.float32)
        fn = f.copy()
        fn[3, 4] = np.nan
        fn[20, 30:35] = np.nan
        add("rice_f32_dither1.fz", fn, compression_type="RICE_1", quantize_method=1)
        add("rice_f32_seed.fz", f, compression_type="RICE_1", quantize_method=1, dither_seed=9876, tile_shape=(8, 24))
        fz = f.copy()
        fz.ravel()[::7] = 0.0  # exact zeros inside quantized tiles (ZERO_VALUE)
        add("gzip2_f32_dither2.fz", fz, compression_type="GZIP_2", quantize_method=2)
        add("rice_f32_nodither.fz", f, compression_type="RICE_1", quantize_method=-1, quantize_level=4)
        add("gzip1_f32_lossless.fz", fn, compression_type="GZIP_1", quantize_level=0)
        add("gzip2_f32_lossless.fz", f, compression_type="GZIP_2", quantize_level=0)
        add("rice_f64.fz", sky, compression_type="RICE_1", quantize_method=1)
        flat = f.copy()
        flat[:10, :] = 7.0  # tiles that cannot be quantized: stored losslessly in GZIP_COMPRESSED_DATA
        add("rice_f32_flat.fz", flat, compression_type="RICE_1", tile_shape=(10, 70))
        s16 = ints(np.int16, 0, 3000)
        s16[0, :5] = 7
        sh = fits.Header()
        sh["BSCALE"] = 0.37
        sh["BZERO"] = -12.5
        sh["BLANK"] = 7
        hdu = fits.CompImageHDU(s16, header=sh, compression_type="RICE_1", do_not_scale_image_data=True)
        bio = io.BytesIO()
        fits.HDUList([fits.PrimaryHDU(), hdu]).writeto(bio)
        (FILES / "rice_scaled16.fz").write_bytes(bio.getvalue())
        out.append({"file": "rice_scaled16.fz", "expected": plane(FILES / "rice_scaled16.fz"), "time": None, "tz": False,
                    "exposure": None})
        add("rice_cube3.fz", rng.normal(100, 9, (3, h, w)).astype(np.float32), compression_type="RICE_1")
        add("hcompress.fz", ints(np.int16, 0, 3000), compression_type="HCOMPRESS_1", error="HCOMPRESS_1")
    finally:
        det.FITS_EXT = saved
    return out


def raw_cases(rng):
    """Synthetic uncompressed CFA DNGs read through rawpy (LibRaw). Real camera frames are tested from ASCAL_BENCH_DIR."""
    out = []
    a = lambda h, w, hi=65535: rng.integers(0, hi, (h, w), endpoint=True).astype(np.uint16)
    cases = [("rggb.dng", a(24, 34), {}), ("bggr.dng", a(24, 34), dict(pattern=(2, 1, 1, 0))),
             ("grbg.dng", a(24, 34), dict(pattern=(1, 0, 2, 1))), ("gbrg.dng", a(24, 34), dict(pattern=(1, 2, 0, 1))),
             ("black_white.dng", a(24, 34, 16383), dict(black=512, white=16000, wb_neutral=(0.5, 1, 0.7))),
             ("packed12.dng", a(24, 34, 4095), dict(bits=12, black=128, white=4095)),
             ("orient6.dng", a(25, 30), dict(orientation=6)), ("orient3.dng", a(25, 30), dict(orientation=3)),
             ("odd.dng", a(23, 31), dict(pattern=(1, 0, 2, 1)))]
    for name, cfa, kw in cases:
        p = FILES / name
        write_dng(p, cfa, **kw)
        out.append({"file": name, "expected": plane(p)})
    return out


def exif_jpeg(path, exif_items, ifd_items):
    im = Image.fromarray(np.full((8, 8, 3), 100, np.uint8))
    ex = Image.Exif()
    for k, v in exif_items.items():
        ex[k] = v
    if ifd_items:
        sub = ex.get_ifd(0x8769)
        for k, v in ifd_items.items():
            sub[k] = v
    im.save(path, exif=ex)


def exif_cases():
    from PIL.TiffImagePlugin import IFDRational
    out = []
    specs = {
        "exif_full.jpg": ({271: "Cam"}, {33434: IFDRational(1, 30), 36867: "2025:06:07 21:22:23", 34855: 800}),
        "exif_ifd0_date.jpg": ({306: "2025:06:07 01:02:03"}, {33434: IFDRational(25, 1)}),
        "exif_bad_date.jpg": ({}, {33434: IFDRational(2, 1), 36867: "2025-06-07 01:02:03", 34855: 400}),
        "exif_none.jpg": ({}, {}),
        "exif_loose.jpg": ({}, {36867: "2025:6:7 1:2:3", 34855: 100}),
        "exif_zero_exp.jpg": ({}, {33434: IFDRational(0, 1), 36867: "2024:02:29 23:59:59"}),
    }
    for name, (ifd0, ifd) in specs.items():
        exif_jpeg(FILES / name, ifd0, ifd)
    # PNG eXIf and TIFF tags
    ex = Image.Exif()
    ex.get_ifd(0x8769)[33434] = IFDRational(13, 10)
    ex.get_ifd(0x8769)[36867] = "2023:12:31 23:59:58"
    ex[271] = "Cam"
    Image.fromarray(np.full((8, 8), 7, np.uint8)).save(FILES / "exif.png", exif=ex.tobytes())
    Image.fromarray(np.full((8, 8), 7, np.uint8)).save(FILES / "exif.tif",
                                                       tiffinfo={33434: IFDRational(13, 10), 306: "2023:12:31 23:59:58"})
    for name in list(specs) + ["exif.png", "exif.tif"]:
        e = read_exif(FILES / name)
        out.append({"file": name, "exposure_s": e.get("exposure_s"), "datetime": e["datetime"].isoformat() if "datetime" in e else None,
                    "iso": e.get("iso")})
    return out


def time_cases():
    out = []
    # file names with timestamps (copies of a JPEG without EXIF time)
    src = FILES / "exif_none.jpg"
    cases = [
        ("2026_07_08_01_01_06.jpg", dict()),
        ("cam-2026-10-25T02-30-00.jpg", dict(tz="Europe/Madrid")),    # ambiguous (DST end): fold=0
        ("cam_2026_03_29_02_30_00.jpg", dict(tz="Europe/Madrid")),    # non-existent (DST start)
        ("x2026_03_08_02_15_00.jpg", dict(tz="America/New_York", exposure_s=15)),
        ("2026_01_01_00_00_00.jpg", dict(tz="Asia/Kolkata", exposure_s=0.333)),
        ("exif_full.jpg", dict(tz="Pacific/Chatham")),
        ("exif_full.jpg", dict(time=datetime(2026, 5, 4, 3, 2, 1, tzinfo=timezone.utc))),
        ("exif_full.jpg", dict(time=datetime(2026, 5, 4, 3, 2, 1), tz="Europe/Madrid", mid_exposure=False)),
        ("exif_bad_date.jpg", dict(exposure_s=None)),
    ]
    for name, kw in cases:
        p = FILES / name
        if not p.exists():
            shutil.copy(src, p)
        rec = {"file": name, "kw": {k: (v.isoformat() if isinstance(v, datetime) else v) for k, v in kw.items()}}
        try:
            t, e = frame_time(p, **kw)
            rec.update(utc=t.isoformat(), exposure=e)
        except Exception as exc:
            rec.update(error=type(exc).__name__)
        out.append(rec)
    return out


if __name__ == "__main__":
    if FILES.exists():
        shutil.rmtree(FILES)
    FILES.mkdir(parents=True)
    rng = np.random.default_rng(97)
    obj = {"png": png_cases(rng), "tiff": tiff_cases(rng), "jpeg": jpeg_cases(rng), "fits": fits_cases(rng),
           "raw": raw_cases(rng), "exif": exif_cases()}
    obj["fitsz"] = fitsz_cases(np.random.default_rng(98))
    obj["time"] = time_cases()
    OUT.mkdir(parents=True, exist_ok=True)
    with open(OUT / "io.json.gz", "wb") as fh, gzip.GzipFile(filename="", mode="wb", fileobj=fh, mtime=0) as gz:
        gz.write(json.dumps(obj, separators=(",", ":")).encode())
    print(sum(p.stat().st_size for p in FILES.iterdir()), "bytes in", len(list(FILES.iterdir())), "files")
    for t in obj["time"]:
        print(t)
    for e in obj["exif"]:
        print(e)
    for x in obj["fits"]:
        print(x["file"], x["time"], x["tz"], x["exposure"])
