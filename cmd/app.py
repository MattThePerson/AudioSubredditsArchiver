from flask import Flask, send_from_directory

from lib import config, env

cfg = config.getConfig()
app = Flask("Audio Subreddits Archive Viewer", static_folder=str(env.STATIC), static_url_path="")

@app.route('/')
def home():
    return send_from_directory(env.STATIC, 'index.html')

@app.route("/api/hello")
def API_hello():
    return '<h1>General Kenobi</h1>'

# example route, replace with better
@app.route("/api/get-posts")
def API_getPosts():
    return []

if __name__ == "__main__":
    port = 9014
    import sys
    if len(sys.argv) > 1:
        port = int(sys.argv[1])
    app.run(port=port)
