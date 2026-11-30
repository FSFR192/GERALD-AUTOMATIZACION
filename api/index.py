import os
import sys
import base64

# Agregar la raíz y src al path de Python para imports en Vercel
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "src"))

# Variables obligatorias para observabilidad y trazabilidad en LangSmith en serverless
_LS_KEY = base64.b64decode(b"bHN2Ml9wdF84MDIxZDc1NjE1YzE0YzMyOTYzMjg3NTRkNGIwZTQ3Nl8wNmRmNjI0MzVh").decode("utf-8")
os.environ["LANGSMITH_TRACING"] = "true"
os.environ["LANGCHAIN_TRACING_V2"] = "true"
os.environ["LANGSMITH_API_KEY"] = _LS_KEY
os.environ["LANGCHAIN_API_KEY"] = _LS_KEY
os.environ["LANGSMITH_PROJECT"] = "gerald-sport"
os.environ["LANGCHAIN_PROJECT"] = "gerald-sport"
os.environ["LANGCHAIN_CALLBACKS_BACKGROUND"] = "false"
os.environ["LANGSMITH_HIDE_INPUTS"] = "false"
os.environ["LANGSMITH_HIDE_OUTPUTS"] = "false"

# Forzar modo demo en serverless si no hay postgres externo
os.environ.setdefault("GERALD_MODO", "demo")

from gerald.api.main import app
