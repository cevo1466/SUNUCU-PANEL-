import os

from fastapi import FastAPI

app = FastAPI()


@app.get("/")
def home():
    return {"ornek": f"fastapi-{os.environ.get('SURUM')}"}
