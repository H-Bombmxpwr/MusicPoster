"""Exercise real Pillow rendering and export after dependency upgrades."""

import io
import unittest
from unittest.mock import Mock, patch
from xml.etree import ElementTree

from PIL import Image, ImageDraw

from src.album import Album
from src.helper import ASPECT_PRESETS, POSTER_STYLES, TEXTURES, Utility


class RenderingTests(unittest.TestCase):
    def setUp(self):
        # Use a synthetic cover and metadata, with no Spotify or network access.
        self.album = Album.__new__(Album)
        self.album.artist_name = 'Test Artist'
        self.album.album_name = 'Test Album'
        self.album.album_id = 'ExampleAlbum123'
        self.album.spotify_type = 'album'
        self.album.background = '#f0e0c0'
        self.album.text_color = '#102030'
        self.album.tabulated = False
        self.album.dotted = False
        self.album._cached_images = [{'url': 'https://example.invalid/cover.png'}]
        self.album._cached_label = 'Test Label'
        self.album._cached_release_date = '2026-01-01'
        self.album._cached_tracks = [
            {'name': 'First Track', 'duration_ms': 180000},
            {'name': 'Second Track', 'duration_ms': 200000},
        ]
        self.album._cached_total_tracks = 2
        self.cover = Image.new('RGB', (128, 128), '#6040a0')
        ImageDraw.Draw(self.cover).rectangle((64, 0, 127, 127), fill='#f08030')
        buffer = io.BytesIO()
        self.cover.save(buffer, 'PNG')
        self.cover_bytes = buffer.getvalue()
        self.network = patch('requests.sessions.Session.request', side_effect=AssertionError('Unexpected network request'))
        self.network.start()
        self.addCleanup(self.network.stop)

    def test_cover_decoding_and_color_palette(self):
        response = Mock(content=self.cover_bytes)
        with patch('src.helper.requests.get', return_value=response):
            utility = Utility(self.album, resolution='low', show_code=False)
            image = utility.fetch_album_cover('https://example.invalid/unique-cover.png')
        self.assertEqual(image.size, (128, 128))
        self.assertEqual(image.mode, 'RGBA')
        self.assertEqual(set(utility.get_colors(image, numcolors=2)), {(96, 64, 160), (240, 128, 48)})

    def test_all_layouts_shapes_and_raster_exports(self):
        with patch.object(Utility, '_fetch_cover', return_value=self.cover.convert('RGBA')):
            for style in POSTER_STYLES:
                for aspect, dimensions in ASPECT_PRESETS.items():
                    with self.subTest(style=style, aspect=aspect):
                        utility = Utility(self.album, resolution='low', style=style, aspect=aspect, show_code=False)
                        poster = utility.buildPoster()
                        expected = (int(dimensions['base_width'] * 0.5), int(dimensions['base_height'] * 0.5))
                        self.assertEqual(poster.size, expected)
                        for image_format in ('PNG', 'JPEG', 'WEBP'):
                            buffer = io.BytesIO()
                            poster.convert('RGB').save(buffer, image_format)
                            buffer.seek(0)
                            with Image.open(buffer) as decoded:
                                decoded.load()
                                self.assertEqual(decoded.size, expected)
                                self.assertEqual(decoded.format, image_format)

    def test_textures_and_editable_svg_exports(self):
        with patch.object(Utility, '_fetch_cover', return_value=self.cover.convert('RGBA')):
            for texture in TEXTURES:
                with self.subTest(texture=texture):
                    poster = Utility(self.album, resolution='low', texture=texture, show_code=False).buildPoster()
                    self.assertEqual(poster.size, (370, 600))
            for style in POSTER_STYLES:
                with self.subTest(style=style):
                    utility = Utility(self.album, resolution='low', style=style, show_code=False)
                    root = ElementTree.fromstring(utility.generateSVG())
                    self.assertEqual(root.tag, '{http://www.w3.org/2000/svg}svg')
                    self.assertTrue(root.findall('.//{*}text'))
                    self.assertTrue(root.findall('.//{*}image'))


if __name__ == '__main__':
    unittest.main()
