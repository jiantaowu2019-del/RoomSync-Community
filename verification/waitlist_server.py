"""Local verification wrapper exposing the process that served each HTTP response."""
import os

from api.main import app as community


async def app(scope, receive, send):
    async def identify(message):
        if message["type"] == "http.response.start":
            message["headers"] = [*message.get("headers", []),
                                  (b"x-waitlist-test-pid", str(os.getpid()).encode("ascii"))]
        await send(message)

    await community(scope, receive, identify)
