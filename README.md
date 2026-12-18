# Wikis Tankstations

Vind DKV-tankstations in heel Europa: langs je route of bij jou in de buurt. Kies een station en navigeer erheen met Google Maps, als tussenstop op je route of rechtstreeks.

**Live:** https://jorgvreeswijk.github.io/Wikis-Tankstations/

## Zo werkt het

- **Langs route**: vul een bestemming in (vertrek is standaard je huidige locatie). Je ziet alle DKV-stations binnen 1, 2, 5 of 10 km van de route, op volgorde van kilometerpunt. Lang drukken op de kaart kiest daar een bestemming.
- **In de buurt**: alle DKV-stations binnen 5 tot 50 km van je locatie, dichtstbij eerst.
- **Filters**: vrachtwagen, 24 uur open, AdBlue, snelweg, truckparking, douche, en via "Meer filters" ook LNG, CNG, HVO, beveiligd parkeren, truckwash en meer.
- **Navigeren**: de blauwe knop opent Google Maps met het station als tussenstop naar je bestemming. In het detailscherm kun je ook alleen naar het station navigeren, of Waze gebruiken.
- **Route delen**: de adresbalk bevat de route (`?van=…&naar=…`), dus een link delen opent dezelfde route.
- **Op je telefoon**: open de site en kies "Zet op beginscherm". De app onthoudt je laatste route en filters en werkt met de stationsdata ook bij slecht bereik.

## Hoe het in elkaar zit

| Onderdeel | Bron |
|---|---|
| Stationsdata | DKV Maps (my.dkv-mobility.com/maps), wekelijks opgehaald door een GitHub Action |
| Kaart | OpenStreetMap via Leaflet |
| Route | OSRM (router.project-osrm.org, met routing.openstreetmap.de als reserve) |
| Adressen zoeken | Photon (photon.komoot.io) |

De DKV-API accepteert geen aanroepen vanaf andere websites. Daarom haalt `scripts/fetch_dkv.py` alle ~77.000 stations op en schrijft ze als statische bestanden naar `data/` (opgeknipt in vakken van 4×4 graden). De app laadt alleen de vakken die langs je route liggen. Zo draait alles op GitHub Pages, zonder server en zonder API-key.

### Data handmatig verversen

Ga naar **Actions → Data bijwerken en publiceren → Run workflow**. Lokaal kan het ook:

```bash
python3 scripts/fetch_dkv.py data
```

Het script gebruikt alleen de Python-standaardbibliotheek en duurt een paar minuten.

### Lokaal draaien

```bash
python3 -m http.server 8000
```

en open http://localhost:8000.

## Bestanden

```
index.html            pagina
css/app.css           vormgeving (in-Flux design system: Inter, #3B82F6, 8px radius, licht/donker)
js/app.js             app-logica: kaart, route, lijst, details, mobiel paneel
js/geo.js             afstand tot de route en kilometerpunt
js/services.js        adres zoeken en route berekenen
js/data.js            stationsdata laden en filteren
sw.js                 offline cache
scripts/fetch_dkv.py  DKV-data ophalen
data/                 gegenereerde stationsdata
```
