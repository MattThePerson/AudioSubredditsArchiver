import yaml
from pydantic import BaseModel

from lib import env

class Config(BaseModel):
    data_dir: str                           # download dir
    bookmarks_browser: str=""
    bookmarks_browser_profile: str=""
    bookmarks_foldername: str=""

def getConfig(create=False):

    config_file = env.ROOT / "config.yaml"
    if not config_file.exists():
        if create:
            print("creating template config.yaml to:", str(config_file))
            cfg = Config(
                data_dir="/data/dir/here",
            )
            data = cfg.model_dump()
            with open(config_file, "w") as f:
                yaml.safe_dump(data, f, sort_keys=False)
            print("please fill in the data_dir")
            import sys; sys.exit()
        else:
            raise FileNotFoundError("ERROR: No config.yaml file, please run the downloader")

    with open(str(config_file), "r") as f:
        raw = yaml.safe_load(f)
    return Config.model_validate(raw)
