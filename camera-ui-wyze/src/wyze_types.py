from typing import NotRequired, TypedDict


class WyzeConfig(TypedDict):
    username: str
    password: str
    apiId: str
    apiKey: str
    accessToken: NotRequired[str]
    refreshToken: NotRequired[str]
