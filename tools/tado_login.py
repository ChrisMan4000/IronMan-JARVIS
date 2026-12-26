"""Log Jarvis in to Tado once (device login in the browser) and save the token.

  uv run --no-sync python tools\\tado_login.py

The installer runs this too and keeps its output in the install log.
"""

from __future__ import annotations

import os
import webbrowser

from helper_tado import LINK_PREFIX
from PyTado.interface.interface import Tado

from openjarvis.tools.tado_heating import TOKEN_FILE  # the file the Tado tool reads


def main() -> None:
    tado = Tado(token_file_path=str(TOKEN_FILE))
    print("Status:", tado.device_activation_status(), flush=True)
    url = tado.device_verification_url()
    print(
        "Open this link, sign in to your Tado account first (the confirm button does",
        "nothing before that), then approve within 5 minutes:",
        url,
        flush=True,
    )
    # helper_tado takes the link from exactly this line.
    print(LINK_PREFIX + url, flush=True)
    # Opens the default browser (Firefox, Edge, Chrome ...). The installer opens the
    # link itself and sets JARVIS_TADO_NO_BROWSER=1, so that only ONE tab opens.
    if os.environ.get("JARVIS_TADO_NO_BROWSER") == "1":
        print("(Browser not opened here: the setup opens the link.)", flush=True)
    elif not webbrowser.open(url):
        print("(Could not open a browser by itself: copy the link above.)", flush=True)
    tado.device_activation()
    print("Login OK", flush=True)


if __name__ == "__main__":
    main()  # an error ends the script with its traceback, which the install log keeps
