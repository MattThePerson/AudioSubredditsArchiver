from typing import Literal

from pydantic import BaseModel, Field


class Comment(BaseModel):
    id: str
    author: str
    body: str
    score: int
    date: str
    body_html: str = ''
    replies: list['Comment'] = []

Comment.model_rebuild()


class MediaRef(BaseModel):
    url: str
    media_id: str       # e.g. "soundgasm_abc"
    filename: str       # e.g. "soundgasm_abc.m4a"
    audio_title: str | None = None


class Post(BaseModel):
    post_id: str
    url: str
    subreddit: str
    author: str
    date_uploaded: str
    title_raw: str
    flair: str
    body_html: str
    source: str = "reddit.com"
    media_urls: list[str] = Field(default=[], exclude=True)  # scrape-time working list; never serialized
    media: list[MediaRef] = []      # populated after download; stored in post.json
    upvotes: int = 0                # transient: scraped alongside post but stored in Interact, excluded from post.json


class ParsedPost(BaseModel):
    # Intermediate type returned by scraper.parse_title(); folded into PostIndexEntry for storage
    title: str
    category: str
    tags: list[str]


class Interact(BaseModel):
    date_scraped: str = ''
    date_added: str = ''
    upvotes: int = 0
    comments: list[Comment] = []


class UserEntry(BaseModel):
    user_tags: list[str] = []
    user_favourited: bool = False
    date_favourited: str | None = None


class PostIndexEntry(BaseModel):
    # Denormalized entry in posts.json: everything needed for list view / filtering
    post_id: str
    url: str
    subreddit: str
    author: str
    date_uploaded: str
    title_raw: str
    flair: str
    media: list[MediaRef] = []
    title: str
    category: str
    tags: list[str]
    date_scraped: str
    date_added: str
    upvotes: int
    comments_count: int = 0
    source: str = "reddit.com"


class DownloadEntry(BaseModel):
    url: str
    date_downloaded: str
    media_status: Literal['ok', 'failed', 'pending']


class MediaResult(BaseModel):
    status: Literal['ok', 'exists', 'failed']
    filename: str | None = None
    media_id: str | None = None
    audio_title: str | None = None
    elapsed: float = 0.0
    error: str | None = None


class MediaEntry(BaseModel):
    url: str = ""
    filename: str = ""
    date_downloaded: str = ""
    duration: float | None = None
    filesize: int | None = None
    title: str | None = None
    description: str | None = None
    date_uploaded: str | None = None
    author: str | None = None
    extractor: str | None = None
