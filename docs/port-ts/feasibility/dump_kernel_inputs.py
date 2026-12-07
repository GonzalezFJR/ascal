"""Dump the luminance plane and the reference detections / bright stars of a frame for the JS kernel benchmark."""
import sys, json
sys.path.insert(0, str(__import__("pathlib").Path(__file__).resolve().parents[3]))  # repository root
import numpy as np
from datetime import datetime, timezone
from ascal import detect, config
from ascal.catalog import sky_stars
path, lat, lon, utc, tag = sys.argv[1], float(sys.argv[2]), float(sys.argv[3]), sys.argv[4], sys.argv[5]
g = detect.read_image(path)
g.astype("<f4").tofile(f"{tag}.f32")
fr = detect.load_frame(path, time=datetime.fromisoformat(utc).replace(tzinfo=timezone.utc), keep_image=False)
b = sky_stars(lat, lon, fr.utc, min_alt=40.0, max_mag=3.0)
o = fr.detections.order
json.dump({"w": g.shape[1], "h": g.shape[0], "disc": fr.disc, "fwhm": fr.info["fwhm"], "box": fr.info["detect_kwargs"].get("box_size", 128),
           "noise": fr.detections.noise, "n_det": len(fr.detections),
           "det_x": fr.detections.x[o].round(2).tolist(), "det_y": fr.detections.y[o].round(2).tolist(),
           "star_alt": b.alt.tolist(), "star_az": b.az.tolist()}, open(f"{tag}.json", "w"))
print(tag, g.shape, len(fr.detections), "bright stars", len(b.alt), "fwhm", fr.info["fwhm"], "box", fr.info["detect_kwargs"].get("box_size"))
