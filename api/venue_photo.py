from io import BytesIO

from fastapi import HTTPException, Request
from PIL import Image, ImageOps


MAX_UPLOAD_BYTES = 4 * 1024 * 1024
MAX_SOURCE_EDGE = 8_000
MAX_SOURCE_PIXELS = 24_000_000
OUTPUT_EDGE = 1_280
SUPPORTED_FORMATS = ("JPEG", "PNG", "WEBP")


async def read_venue_photo(request: Request):
    payload = bytearray()
    async for chunk in request.stream():
        if len(payload) + len(chunk) > MAX_UPLOAD_BYTES:
            raise HTTPException(413, "Choose a venue photo no larger than 4 MB.")
        payload.extend(chunk)
    return payload


def venue_jpeg(payload):
    try:
        with Image.open(BytesIO(payload), formats=SUPPORTED_FORMATS) as source:
            width, height = source.size
            if width * height > MAX_SOURCE_PIXELS or max(width, height) > MAX_SOURCE_EDGE:
                raise HTTPException(413, "Choose a venue photo up to 24 megapixels and 8,000 pixels per side.")
            if source.format not in SUPPORTED_FORMATS or getattr(source, "n_frames", 1) != 1:
                raise HTTPException(422, "Choose a still JPEG, PNG, or WebP image.")
            oriented = ImageOps.exif_transpose(source)
            oriented.thumbnail((OUTPUT_EDGE, OUTPUT_EDGE), Image.Resampling.LANCZOS)
            pixels = oriented.convert("RGBA")
            # Use a fresh raster so the JPEG carries no source EXIF, profiles, or text.
            jpeg = Image.new("RGB", pixels.size, "white")
            jpeg.paste(pixels, mask=pixels.getchannel("A"))
            output = BytesIO()
            jpeg.save(output, format="JPEG", quality=86, optimize=True)
            return output.getvalue()
    except Image.DecompressionBombError as error:
        raise HTTPException(413, "Choose a smaller venue photo.") from error
    except (OSError, ValueError, SyntaxError) as error:
        raise HTTPException(422, "Choose a readable still JPEG, PNG, or WebP image.") from error
