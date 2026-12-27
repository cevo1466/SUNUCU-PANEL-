import os

from django.http import HttpResponse
from django.urls import path

urlpatterns = [path("", lambda request: HttpResponse(f"django-{os.environ.get('SURUM')}-uid{os.getuid()}"))]
