from datetime import datetime, timezone
from urllib.parse import unquote, urlsplit


def https_map_url(value):
    try:
        parts = urlsplit(value)
        valid_transport = (parts.scheme == "https" and parts.port in (None, 443)
                           and parts.username is None and parts.password is None)
    except ValueError:
        return False
    if not valid_transport or "\\" in value or any(char.isspace() or ord(char) < 32 or ord(char) == 127 for char in value):
        return False
    host = parts.hostname
    path = parts.path
    decoded_path = unquote(path)
    if "\\" in decoded_path or any(segment in (".", "..") for segment in decoded_path.split("/")):
        return False
    if host in ("google.com", "www.google.com"):
        return path == "/maps" or path.startswith("/maps/")
    if host == "maps.google.com":
        return path in ("", "/", "/maps") or path.startswith("/maps/")
    return host in ("maps.apple.com", "openstreetmap.org", "www.openstreetmap.org")


def configured_ledger_origin(value):
    try:
        parts = urlsplit(value)
        valid_port = parts.port is None or parts.port > 0
    except ValueError:
        return None
    local_http = parts.scheme == "http" and parts.hostname in ("localhost", "127.0.0.1", "::1")
    if (not parts.hostname or not valid_port or (parts.scheme != "https" and not local_http)
            or parts.username is not None or parts.password is not None or parts.path not in ("", "/")
            or any(char in value for char in "\\?#") or any(char.isspace() or ord(char) < 32 for char in value)):
        return None
    return f"{parts.scheme}://{parts.netloc.lower()}"


def calendar_text(value):
    return (value.replace("\\", "\\\\").replace("\r\n", "\n").replace("\r", "\n").replace("\n", "\\n")
            .replace(";", "\\;").replace(",", "\\,"))


def fold_calendar_line(line):
    # iCalendar counts UTF-8 octets and gives continuation lines a leading space.
    size = 0
    chunks = []
    for char in line:
        width = len(char.encode("utf-8"))
        if size + width > 75:
            chunks.append("\r\n ")
            size = 1
        chunks.append(char)
        size += width
    return "".join(chunks)


def activity_calendar(activity, url):
    start = activity["starts"].astimezone(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    lines = [
        "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//RoomSync//Community//EN",
        "BEGIN:VEVENT", f"UID:{activity['id']}@community.roomsync",
        f"DTSTAMP:{stamp}", f"DTSTART:{start}",
        f"SUMMARY:{calendar_text(activity['title'])}", f"LOCATION:{calendar_text(activity['place'])}",
        f"URL:{url}", "END:VEVENT", "END:VCALENDAR",
    ]
    return "\r\n".join(fold_calendar_line(line) for line in lines) + "\r\n"
