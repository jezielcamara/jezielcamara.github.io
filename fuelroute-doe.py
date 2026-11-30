"""Publish validated DOE NCR price reports; retain the last verified snapshot on failure."""
import datetime as dt
import io
import json
import os
import re
import sys
from pathlib import Path
from urllib.parse import urljoin, urlsplit
from urllib.request import Request, urlopen

import pdfplumber
from bs4 import BeautifulSoup

INDEX = "https://doe.gov.ph/data-and-prices/liquid-fuels/retail-pump-prices/ncr-pump-prices"
HOSTS = {"doe.gov.ph", "prod-cms.doe.gov.ph", "d24qbtp4vooyzi.cloudfront.net"}
AREAS = ("Caloocan", "Las Piñas", "Makati", "Malabon", "Mandaluyong", "Manila",
         "Marikina", "Muntinlupa", "Navotas", "Parañaque", "Pasay", "Pasig",
         "Pateros", "Quezon", "San Juan", "Taguig", "Valenzuela")
GRADES = {"DIESEL", "DIESEL PLUS", "RON 91", "RON 95", "RON 97", "RON 100"}
MONTHS = dict(zip("jan feb mar apr may jun jul aug sep oct nov dec".split(), range(1, 13)))
PERIOD = re.compile(
    r"\b([A-Za-z]{3,9})\.?\s+(\d{1,2})\s*(?:[-–—]|\bto\b)\s*"
    r"(?:([A-Za-z]{3,9})\.?\s+)?(\d{1,2})\s*,?\s*(20\d{2})\b", re.I
)
NUMBER = r"\d{1,3}\.\d{2}"


def philippine_today():
    return dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).date()


def fetch(url):
    if urlsplit(url).scheme != "https" or urlsplit(url).hostname not in HOSTS:
        raise ValueError("Unrecognized DOE host")
    with urlopen(Request(url, headers={"User-Agent": "FuelRoute-PH DOE report reader"}),
                 timeout=30) as response:
        if urlsplit(response.url).scheme != "https" or urlsplit(response.url).hostname not in HOSTS:
            raise ValueError("Unrecognized DOE redirect")
        data = response.read(8_000_001)
        if len(data) > 8_000_000:
            raise ValueError("DOE file exceeds the size limit")
        return data


def period(text):
    for left, day1, right, day2, year in PERIOD.findall(" ".join(text.split())):
        m1, m2 = MONTHS.get(left[:3].lower()), MONTHS.get((right or left)[:3].lower())
        if m1 is None or m2 is None:
            continue
        try:
            start = dt.date(int(year) - (m1 > m2), m1, int(day1))
            end = dt.date(int(year), m2, int(day2))
        except ValueError:
            continue
        if 2 <= (end - start).days <= 10 and end <= philippine_today() + dt.timedelta(days=10):
            return start.isoformat(), end.isoformat()
    raise ValueError("Report period could not be verified")


def clean(value):
    return " ".join((value or "").replace("₱", "").split())


def recognized_area(raw):
    text = clean(raw).casefold()
    text = text.replace("paranaque", "parañaque").replace("las pinas", "las piñas")
    text = re.sub(r"\s+(?:ron\s*\d+|diesel(?: plus)?|kerosene)$", "", text)
    for name in AREAS:
        if text == name.casefold() or text == name.casefold() + " city" or text == "city of " + name.casefold():
            return name if name == "Pateros" else name + " City"
    return None


def read_prices(tables):
    prices = {}
    for table in tables:
        area = None
        indexes = None
        for row in table:
            row = [clean(value) for value in row]
            upper = [value.upper() for value in row]
            overall = next((i for i, text in enumerate(upper) if "OVERALL" in text and "RANGE" in text), None)
            common = next((i for i, text in enumerate(upper) if "COMMON" in text and "PRICE" in text), None)
            if overall is not None and common is not None:
                indexes = overall, common
                continue
            if row:
                area = next((name for value in row[:2] if (name := recognized_area(value))), area)
            grade = next((grade for grade in GRADES if any(value == grade or value.endswith(" " + grade) for value in upper[:3])), None)
            if not area or not grade:
                continue
            if indexes is not None and len(row) > max(indexes):
                low_column, common_column = indexes
                values = re.findall(NUMBER, " ".join(row[low_column:common_column]))
                common_text = row[common_column]
            else:
                values, common_text = [], ""
            if not values:
                # A continued table can start below the column titles on a new page.
                tail = [value for value in row[-5:] if value]
                range_pattern = rf"^({NUMBER})\s*[-—–]\s*({NUMBER})$"
                for i in range(len(tail) - 1, -1, -1):
                    if match := re.fullmatch(range_pattern, tail[i]):
                        values = list(match.groups())
                        common_text = tail[i + 1] if i + 1 < len(tail) else ""
                        break
            if not 1 <= len(values) <= 2:
                continue
            low, high = float(values[0]), float(values[-1])
            typical = re.fullmatch(NUMBER, common_text)
            typical = float(typical[0]) if typical else None
            if not 5 <= low <= high <= 250 or typical is not None and not low <= typical <= high:
                raise ValueError("Conflicting or out-of-range pump prices")
            value = [low, high, typical]
            grades = prices.setdefault(area, {})
            if grade in grades and grades[grade] != value:
                raise ValueError("Conflicting prices for a city and grade")
            grades[grade] = value
    if sum("DIESEL" in rows and "RON 91" in rows for rows in prices.values()) < 8:
        raise ValueError("Too few complete city records")
    return prices


def parse_report(link):
    with pdfplumber.open(io.BytesIO(fetch(link))) as pdf:
        header = (pdf.pages[0].extract_text() or "")[:1000]
        if "NCR" not in header.upper():
            raise ValueError("Expected an NCR report")
        start, end = period(header)
        prices = read_prices([table for page in pdf.pages for table in page.extract_tables()])
    return start, end, prices


def main(output=Path("fuel-prices.json")):
    previous = json.loads(output.read_text(encoding="utf-8"))
    html = BeautifulSoup(fetch(INDEX), "html.parser")
    links = {}
    for anchor in html.select("a[href]"):
        link = urljoin(INDEX, anchor["href"])
        if urlsplit(link).hostname not in HOSTS or not urlsplit(link).path.lower().endswith(".pdf"):
            continue
        year = philippine_today().year
        for candidate_year in (year, year - 1):
            try:
                _, end = period(f"{anchor.get_text(' ', strip=True)} {candidate_year}")
            except ValueError:
                continue
            links[link] = end
            break
        if len(links) >= 12:
            break
    if not links:
        raise RuntimeError("Kept the last verified report. DOE report dates could not be read.")
    verify_existing = os.environ.get("GITHUB_EVENT_NAME") == "workflow_dispatch"
    if verify_existing:
        _, end, prices = parse_report(previous["source"])
        if end != previous["to"]:
            raise ValueError("The published report date does not match its source")
        compared, missing = 0, []
        for area, grades in previous["areas"].items():
            for grade, value in grades.items():
                extracted = prices.get(area, {}).get(grade)
                if extracted is None:
                    missing.append(f"{area} {grade}")
                    continue
                if extracted != value:
                    raise ValueError(f"Verified snapshot differs from source: {area}, {grade}: expected {value}; extracted {extracted}")
                compared += 1
        if compared < 0.8 * (compared + len(missing)):
            raise ValueError(f"Too few existing prices could be verified: {compared}; missing {', '.join(missing)}")
        print(f"Existing report verified against the PDF: {compared} matched prices across {len(prices)} cities")
        if missing:
            print("Rows unavailable to the extractor: " + ", ".join(missing))
    newest = [(link, end) for link, end in links.items() if end > previous["to"]]
    errors = []
    upcoming = []
    today = philippine_today().isoformat()
    for link, listed_end in sorted(newest, key=lambda row: row[1], reverse=True)[:3]:
        try:
            start, end, prices = parse_report(link)
            if end != listed_end:
                raise ValueError("The listed report date does not match its PDF")
        except (ValueError, OSError) as error:
            errors.append(str(error))
            continue
        if start > today:
            upcoming.append(start)
            continue
        doc = {"from": start, "to": end, "source": link, "areas": prices}
        output.write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(f"Validated report ending {end}: {len(prices)} cities")
        for error in errors:
            print(f"Could not verify a newer candidate: {error}", file=sys.stderr)
        return
    if errors:
        raise RuntimeError("Kept the last verified report. " + "; ".join(errors))
    if upcoming:
        print(f"Newer report starts {min(upcoming)}. Kept the last verified report.")
    elif previous["to"] < today:
        print(f"No newer report in the DOE index. The last verified report expired {previous['to']}.")
    else:
        print("No newer report in the DOE index")


if __name__ == "__main__":
    main()
