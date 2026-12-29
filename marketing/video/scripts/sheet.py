import sys, glob
from PIL import Image, ImageDraw
files = sys.argv[2:]
cols = 4
w, h = 480, 270
s = Image.new("RGB", (cols * w, ((len(files) + cols - 1) // cols) * h), "white")
for i, f in enumerate(files):
    im = Image.open(f).convert("RGB").resize((w, h))
    ImageDraw.Draw(im).text((8, 250), f.split("/")[-1], fill="yellow")
    s.paste(im, ((i % cols) * w, (i // cols) * h))
s.save(sys.argv[1])
