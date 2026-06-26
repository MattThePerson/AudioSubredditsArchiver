from typing import Literal
from pydantic import BaseModel


class Comment(BaseModel):
    id: str
    author: str
    body: str
    score: int
    date: str
    replies: list['Comment'] = []

Comment.model_rebuild()


class Post(BaseModel):
    post_id: str
    url: str
    subreddit: str
    author: str
    date_uploaded: str
    title_raw: str
    title: str
    category: str
    tags: list[str]
    flair: str
    body_html: str
    media_urls: list[str]
    upvotes: int = 0  # transient: scraped alongside post but stored in Interact, excluded from post.json


class Interact(BaseModel):
    date_scraped: str
    date_added: str
    upvotes: int
    comments: list[Comment] = []
    user_tags: list[str] = []
    user_favourited: bool = False


class DownloadEntry(BaseModel):
    url: str
    date_downloaded: str
    media_status: Literal['ok', 'failed', 'pending']


class MediaResult(BaseModel):
    status: Literal['ok', 'exists', 'failed']
    filename: str | None = None
    elapsed: float = 0.0
    error: str | None = None
