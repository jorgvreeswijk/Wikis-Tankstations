#!/usr/bin/env python3
"""Haalt alle DKV-tankstations in Europa op en schrijft ze als statische data
voor de app (data/meta.json + data/tiles/*.json).

Bron: de publieke DKV Maps-kaart (my.dkv-mobility.com/maps). Die API staat geen
aanroepen vanaf andere websites toe, daarom halen we de data hier op (lokaal of
via de GitHub Action) en serveert GitHub Pages het resultaat als gewone bestanden.

Alleen standaardbibliotheek, zodat de Action niets hoeft te installeren.
"""

import gzip
import json
import math
import os
import sys
import time
import urllib.error
import urllib.request
from collections import Counter
from datetime import datetime, timezone

API = "https://my.dkv-mobility.com/apidnext/web-maps/api"
HEADERS = {
    "content-type": "application/json",
    "accept": "application/json",
    "accept-encoding": "gzip",
    "origin": "https://my.dkv-mobility.com",
    "referer": "https://my.dkv-mobility.com/maps/",
    "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0 Safari/537.36",
}

# Heel Europa (plus randgebieden waar DKV ook stations heeft).
EUROPE = {
    "upperLeftLat": 72.0,
    "upperLeftLong": -25.0,
    "lowerRightLat": 34.0,
    "lowerRightLong": 45.0,
}
LOCATION = {"latitude": 50.0, "longitude": 10.0}
TILE_DEG = 4  # grootte van een kaartvak in graden

# Kenmerken: (sleutel, subfilter, opties). De volgorde bepaalt de bit in de data,
# dus alleen achteraan toevoegen.
FLAGS = [
    ("truck", None, None),  # isSuitableForTrucks
    ("largeTruck", "Fuel features", ["Suited for large trucks"]),
    ("h24", "Fuel features", ["Open 24h"]),
    ("adblue", "Fuel type", ["AdBlue pump"]),
    ("truckDiesel", "Fuel type", ["Truck diesel"]),
    ("diesel", "Fuel type", ["Diesel"]),
    ("petrol", "Fuel type", ["Petrol"]),
    ("lng", "Fuel type", ["Liquified natural gas (LNG)", "bioLNG"]),
    ("cng", "Fuel type", ["Compressed natural gas (CNG)", "bioCNG"]),
    ("lpg", "Fuel type", ["Autogas (LPG)"]),
    ("hvo", "Fuel type", ["hydrogenatedVegetableOils"]),
    ("hydrogen", "Fuel type", ["Hydrogen - 350 bar", "Hydrogen - 700 bar"]),
    ("motorway", "Fuel features", ["Motorway fuel station"]),
    ("truckParking", "Fuel features", ["Truck parking"]),
    ("secureParking", "Fuel features", ["Truck security parking"]),
    ("truckStop", "Fuel features", ["Truck stop"]),
    ("shower", "Fuel features", ["Bath/shower"]),
    ("food", "Fuel features", ["Restaurant / snack bar"]),
    ("shop", "Fuel features", ["Shop / refreshments"]),
    ("truckWash", "Fuel features", ["Truck/bus wash"]),
    ("highFlow", "Fuel features", ["High pressure pump"]),
    ("appAndGo", "Fuel features", ["appAndGo"]),
]


def post(path, body, tries=5):
    data = json.dumps(body).encode()
    for attempt in range(tries):
        req = urllib.request.Request(API + path, data=data, headers=HEADERS, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=180) as res:
                raw = res.read()
                if res.headers.get("content-encoding") == "gzip":
                    raw = gzip.decompress(raw)
                return json.loads(raw)
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as e:
            detail = ""
            if isinstance(e, urllib.error.HTTPError):
                detail = e.read()[:300].decode(errors="replace")
                if e.code == 400:
                    raise RuntimeError(f"{path}: HTTP 400 {detail}") from e
            wait = 2 ** attempt
            print(f"  ! {path} poging {attempt + 1} mislukt ({e} {detail}); opnieuw over {wait}s",
                  file=sys.stderr)
            time.sleep(wait)
    raise RuntimeError(f"{path}: opgegeven na {tries} pogingen")


def base_body(trucks=False):
    return {**EUROPE, "location": LOCATION, "isSuitableForTrucks": trucks,
            "withNovofleetAcceptance": False}


def viewport_ids(subfilter=None, options=None, trucks=False):
    f = {"id": "refuelling_station"}
    if subfilter:
        f["dropdownSubfilters"] = [{"id": subfilter, "options": options}]
    d = post("/pois/search/viewport/v1", {**base_body(trucks), "filters": [f]})
    ids = set()
    for group in d.get("pois", []):
        if group.get("poiType") == "refuelling_station":
            ids.update(item["id"] for item in group["items"])
    return ids


def station_list():
    stations = {}
    page, total = 1, 1
    while page <= total:
        d = post("/pois/search/station-list/v1",
                 {**base_body(), "filters": [{"id": "refuelling_station"}],
                  "page": page, "pageSize": 1000})
        total = d["totalPages"]
        for p in d["pois"]:
            stations[p["id"]] = p
        print(f"  lijst pagina {page}/{total}: {len(stations)} stations", file=sys.stderr)
        page += 1
    return stations


def details(sid):
    return post(f"/public/pois/fuel/{sid}/details", {
        "distance": {"reference": {"type": "LOCATION",
                                   "location": {"lat": LOCATION["latitude"],
                                                "lon": LOCATION["longitude"]}},
                     "calculation": {"type": "AIR_DISTANCE"}}})


def clean(s):
    return " ".join((s or "").split())


def main(out_dir):
    t0 = time.time()
    print("Alle DKV-tankstations ophalen…", file=sys.stderr)
    all_ids = viewport_ids()
    print(f"  kaart: {len(all_ids)} stations", file=sys.stderr)
    if len(all_ids) < 10000:
        raise RuntimeError(f"Verdacht weinig stations ({len(all_ids)}); niets weggeschreven")

    stations = station_list()
    missing = all_ids - stations.keys()
    print(f"  ontbreekt in lijst: {len(missing)}", file=sys.stderr)
    for sid in sorted(missing)[:2000]:
        try:
            d = details(sid)
            stations[sid] = {"id": sid, "latitude": d["lat"], "longitude": d["lon"],
                             "name": d.get("name"), "street": d.get("street"),
                             "zipCode": d.get("zipCode"), "city": d.get("city"),
                             "country": d.get("country")}
        except Exception as e:  # noqa: BLE001
            print(f"  ! details {sid}: {e}", file=sys.stderr)

    flags = Counter()
    bits = {sid: 0 for sid in stations}
    for bit, (key, sub, opts) in enumerate(FLAGS):
        ids = viewport_ids(trucks=True) if key == "truck" else viewport_ids(sub, opts)
        n = 0
        for sid in ids:
            if sid in bits:
                bits[sid] |= 1 << bit
                n += 1
        flags[key] = n
        print(f"  kenmerk {key}: {n}", file=sys.stderr)
        if n == 0:
            print(f"  ! kenmerk {key} leverde niets op; controleer de filternaam", file=sys.stderr)

    # Indelen in kaartvakken. Per vak: lijst van
    # [id, lat, lon, naam, straat, postcode, plaats, land, bits]
    tiles = {}
    for sid, p in stations.items():
        lat, lon = p.get("latitude"), p.get("longitude")
        if lat is None or lon is None:
            continue
        key = f"{math.floor(lat / TILE_DEG)}_{math.floor(lon / TILE_DEG)}"
        tiles.setdefault(key, []).append([
            sid, round(lat, 5), round(lon, 5), clean(p.get("name")), clean(p.get("street")),
            clean(p.get("zipCode")), clean(p.get("city")), clean(p.get("country")), bits[sid],
        ])

    tiles_dir = os.path.join(out_dir, "tiles")
    os.makedirs(tiles_dir, exist_ok=True)
    for f in os.listdir(tiles_dir):
        if f.endswith(".json"):
            os.remove(os.path.join(tiles_dir, f))
    for key, rows in tiles.items():
        rows.sort(key=lambda r: r[0])
        with open(os.path.join(tiles_dir, key + ".json"), "w", encoding="utf-8") as fh:
            json.dump(rows, fh, ensure_ascii=False, separators=(",", ":"))

    countries = Counter(p.get("country") for p in stations.values())
    meta = {
        "source": "DKV Maps (my.dkv-mobility.com/maps)",
        "updated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "count": sum(len(r) for r in tiles.values()),
        "tileDeg": TILE_DEG,
        "tiles": {k: len(v) for k, v in sorted(tiles.items())},
        "flags": [k for k, _, _ in FLAGS],
        "flagCounts": dict(flags),
        "countries": dict(countries.most_common()),
        "fields": ["id", "lat", "lon", "name", "street", "zip", "city", "country", "flags"],
    }
    with open(os.path.join(out_dir, "meta.json"), "w", encoding="utf-8") as fh:
        json.dump(meta, fh, ensure_ascii=False, indent=1)
    print(f"Klaar: {meta['count']} stations in {len(tiles)} vakken, "
          f"{time.time() - t0:.0f}s", file=sys.stderr)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), "..", "data"))
