"""Offline checks for crawler-visible responses, independent of API credentials."""

import importlib
import json
import unittest
from contextlib import ExitStack
from html.parser import HTMLParser
from unittest.mock import Mock, patch
from urllib.parse import parse_qs, urlsplit
from urllib.robotparser import RobotFileParser
from xml.etree import ElementTree


class Document(HTMLParser):
    def __init__(self, html):
        super().__init__()
        self.tags = []
        self.jsonld = []
        self._jsonld = None
        self.feed(html)

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        self.tags.append((tag, attrs))
        if tag == 'script' and attrs.get('type') == 'application/ld+json':
            self._jsonld = ''

    def handle_data(self, data):
        if self._jsonld is not None:
            self._jsonld += data

    def handle_endtag(self, tag):
        if tag == 'script' and self._jsonld is not None:
            self.jsonld.append(json.loads(self._jsonld))
            self._jsonld = None

    def select(self, tag, **attrs):
        return [a for t, a in self.tags if t == tag and all(a.get(k) == v for k, v in attrs.items())]


class SEOTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # Prevent local credentials, Spotify and Google Drive from being used.
        with ExitStack() as stack:
            stack.enter_context(patch('dotenv.load_dotenv'))
            stack.enter_context(patch.dict('os.environ', {
                'GOOGLE_SERVICE_ACCOUNT_BASE64': 'e30=',
                'FLASK_SECRET_KEY': 'test-only',
            }))
            stack.enter_context(patch('src.spotify_client.get_spotify'))
            stack.enter_context(patch('google.oauth2.service_account.Credentials.from_service_account_info'))
            stack.enter_context(patch('googleapiclient.discovery.build'))
            cls.module = importlib.import_module('app')
        cls.app = cls.module.app
        cls.app.config.update(TESTING=True, SECRET_KEY='test-only')

    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.stack.enter_context(patch.dict('os.environ', {'SITE_URL': 'https://album.hxr.life'}))
        self.manifest = {'source': 'Test chart', 'generated_iso': 'Test date', 'items': [{
            'id': 'ExampleAlbum123', 'name': 'Example & Album', 'artist': 'Test Artist',
            'file': 'example.jpg', 'style': 'frame', 'background': '#123456',
            'text': '#abcdef', 'rank': 1,
        }]}
        self.stack.enter_context(patch.object(self.module.top50, 'ensure_top50', return_value=self.manifest))
        self.stack.enter_context(patch.object(self.module.top50, 'load_manifest', return_value=self.manifest))
        drive = self.stack.enter_context(patch.object(self.module, 'drive_service'))
        drive.files.return_value.list.return_value.execute.return_value = {'files': []}
        oauth = self.stack.enter_context(patch.object(self.module, 'get_spotify_oauth'))
        oauth.return_value.validate_token.return_value = None
        self.client = self.app.test_client()

    def test_public_pages_have_unique_metadata_and_canonicals(self):
        descriptions = set()
        for path in ('/', '/about', '/mosaic', '/gallery', '/top-50',
                     '/spotify-playlist-poster', '/album-poster-printing'):
            with self.subTest(path=path):
                response = self.client.get(path + '?utm_source=test')
                self.assertEqual(response.status_code, 200)
                self.assertNotIn('X-Robots-Tag', response.headers)
                doc = Document(response.get_data(as_text=True))
                self.assertEqual(doc.select('link', rel='canonical'), [
                    {'rel': 'canonical', 'href': 'https://album.hxr.life' + path}])
                self.assertIn('index, follow', doc.select('meta', name='robots')[0]['content'])
                description = doc.select('meta', name='description')[0]['content']
                self.assertTrue(description)
                descriptions.add(description)
                self.assertEqual(len(doc.select('h1')), 1)
        self.assertEqual(len(descriptions), 7)

    def test_home_alias_redirects_and_internal_links_use_root(self):
        response = self.client.get('/home?utm_source=test')
        self.assertEqual(response.status_code, 301)
        self.assertEqual(response.headers['Location'], '/?utm_source=test')
        self.assertEqual(self.client.get(response.headers['Location']).status_code, 200)
        with self.app.test_request_context():
            self.assertEqual(self.module.url_for('home'), '/')

    def test_public_origin_does_not_depend_on_host_header(self):
        with patch.dict('os.environ', {'SITE_URL': ''}):
            response = self.client.get('/', base_url='http://preview.example')
        doc = Document(response.get_data(as_text=True))
        self.assertEqual(doc.select('link', rel='canonical')[0]['href'], 'https://album.hxr.life/')
        with patch.dict('os.environ', {'SITE_URL': 'https://posters.example/'}):
            doc = Document(self.client.get('/').get_data(as_text=True))
            self.assertEqual(doc.select('link', rel='canonical')[0]['href'], 'https://posters.example/')
            self.assertIn('Sitemap: https://posters.example/sitemap.xml',
                          self.client.get('/robots.txt').get_data(as_text=True))

    def test_sitemap_contains_only_unique_canonical_locations(self):
        self.manifest['items'] += [self.manifest['items'][0], {'id': None}, {'id': 'bad<&id'}]
        response = self.client.get('/sitemap.xml')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.mimetype, 'application/xml')
        root = ElementTree.fromstring(response.data)
        locations = [node.text for node in root.findall('{*}url/{*}loc')]
        self.assertEqual(set(locations), {
            'https://album.hxr.life' + path for path in
            ('/', '/about', '/gallery', '/mosaic', '/top-50', '/p/ExampleAlbum123',
             '/spotify-playlist-poster', '/album-poster-printing')
        })
        self.assertEqual(len(locations), len(set(locations)))
        self.module.top50.ensure_top50.assert_not_called()
        with patch.object(self.module.top50, 'load_manifest', return_value=None):
            root = ElementTree.fromstring(self.client.get('/sitemap.xml').data)
            self.assertEqual(len(root.findall('{*}url')), 7)

    def test_robots_allows_pages_and_assets_and_advertises_sitemap(self):
        response = self.client.get('/robots.txt')
        self.assertEqual(response.mimetype, 'text/plain')
        robots = RobotFileParser()
        robots.parse(response.get_data(as_text=True).splitlines())
        self.assertEqual(robots.site_maps(), ['https://album.hxr.life/sitemap.xml'])
        for path in ('/', '/about', '/mosaic', '/gallery', '/top-50', '/p/ExampleAlbum123',
                     '/spotify-playlist-poster', '/album-poster-printing',
                     '/choose-style', '/result', '/my-top-albums', '/callback',
                     '/static/css/index.css', '/static/js/scroll.js', '/thumb/example.jpg'):
            self.assertTrue(robots.can_fetch('Googlebot', 'https://album.hxr.life' + path), path)
        self.assertFalse(robots.can_fetch('Googlebot', 'https://album.hxr.life/top50-refresh'))

    def test_transient_pages_and_errors_send_noindex(self):
        album = Mock(album_found=True, artist_name='Artist', album_name='Album',
                     album_id='ExampleAlbum123', spotify_type='album')
        with patch.object(self.module, 'Album', return_value=album):
            response = self.client.get('/choose-style?album_id=ExampleAlbum123')
        self.assertEqual(response.status_code, 200)
        doc = Document(response.get_data(as_text=True))
        self.assertIn('noindex', doc.select('meta', name='robots')[0]['content'])
        self.assertFalse(doc.select('link', rel='canonical'))
        self.assertEqual(response.headers['X-Robots-Tag'], 'noindex, follow')
        for path in ('/my-top-albums', '/logout', '/top50-status', '/does-not-exist', '/p/bad!id'):
            with self.subTest(path=path):
                self.assertEqual(self.client.get(path).headers['X-Robots-Tag'], 'noindex, follow')

    def test_permalink_canonicals_preserve_playlist_identity_only(self):
        for item_type, suffix in (('album', ''), ('playlist', '?type=playlist')):
            with self.subTest(item_type=item_type):
                with self.app.test_request_context('/p/ExampleAlbum123?style=frame&type=' + item_type):
                    html = self.module.render_result_page(
                        found=True, is_permalink=True, album_id='ExampleAlbum123',
                        album_name='Example Album', artist_name='Artist', spotify_type=item_type,
                    )
                doc = Document(html)
                self.assertEqual(len(doc.select('h1')), 1)
                self.assertEqual(doc.select('link', rel='canonical')[0]['href'],
                                 'https://album.hxr.life/p/ExampleAlbum123' + suffix)
                self.assertNotIn('noindex', doc.select('meta', name='robots')[0]['content'])

    def test_home_structured_data_and_preview_assets(self):
        doc = Document(self.client.get('/').get_data(as_text=True))
        graph = doc.jsonld[0]['@graph']
        self.assertEqual({entry['@type'] for entry in graph}, {'WebSite', 'WebApplication'})
        self.assertTrue(all(entry['url'] == 'https://album.hxr.life/' for entry in graph))
        image = doc.select('meta', property='og:image')[0]['content']
        for path in (urlsplit(image).path, '/static/images/icon.png', '/static/images/apple-touch-icon.png'):
            with self.client.get(path) as response:
                self.assertEqual(response.status_code, 200)
                self.assertTrue(response.mimetype.startswith('image/'))

    def test_chart_cards_have_crawlable_links_with_selected_style_and_colors(self):
        doc = Document(self.client.get('/top-50').get_data(as_text=True))
        href = doc.select('a', **{'class': 'gallery-card'})[0]['href']
        self.assertEqual(urlsplit(href).path, '/p/ExampleAlbum123')
        self.assertEqual(parse_qs(urlsplit(href).query), {
            'style': ['frame'], 'bg': ['123456'], 'text': ['abcdef'],
        })

    def test_examples_have_image_sources_and_work_without_legacy_folder(self):
        with self.app.test_request_context('/mosaic'):
            html = self.module.render_template('poster/mosaic.html', styles=['classic'],
                style_posters={'classic': ['Artist - Album #1 & More.jpg']}, legacy_posters=['Old_Album.jpg'])
        doc = Document(html)
        images = doc.select('img')
        self.assertEqual(len(images), 2)
        for img in images:
            self.assertTrue(img['src'].startswith('/thumb/'))
            self.assertNotIn('data-src', img)
            self.assertIn('album poster', img['alt'])
            self.assertEqual(img['loading'], 'lazy')
        self.assertIn('%23', images[0]['src'])
        with patch.object(self.module.os.path, 'isdir', return_value=False):
            self.assertEqual(self.client.get('/mosaic').status_code, 200)

    def test_guides_are_linked_from_home_and_have_consistent_breadcrumbs(self):
        home = Document(self.client.get('/').get_data(as_text=True))
        for path in ('/spotify-playlist-poster', '/album-poster-printing'):
            with self.subTest(path=path):
                self.assertTrue(home.select('a', href=path))
                doc = Document(self.client.get(path).get_data(as_text=True))
                breadcrumbs = doc.jsonld[0]
                self.assertEqual(breadcrumbs['@type'], 'BreadcrumbList')
                self.assertEqual(breadcrumbs['itemListElement'][0]['item'], 'https://album.hxr.life/')
                self.assertEqual(breadcrumbs['itemListElement'][1]['item'], 'https://album.hxr.life' + path)
                self.assertTrue(doc.select('a', href='/'))

    def test_playlist_landing_form_opens_existing_editor_flow(self):
        doc = Document(self.client.get('/spotify-playlist-poster').get_data(as_text=True))
        form = doc.select('form')[0]
        album_input = doc.select('input', type='url')[0]
        data = {album_input['name']: 'https://open.spotify.com/playlist/ExamplePlaylist123'}
        data.update({field['name']: field['value'] for field in doc.select('input', type='hidden')})
        album = Mock(album_found=True, artist_name='Playlist Owner', album_name='Road Trip',
                     album_id='ExamplePlaylist123', spotify_type='playlist')
        with patch.object(self.module, 'Album', return_value=album) as create_album:
            response = self.client.open(form['action'], method=form['method'], query_string=data)
        self.assertEqual(response.status_code, 200)
        create_album.assert_called_once_with('', data['album'], album_id=None, item_type='playlist')
        self.assertIn('Road Trip', response.get_data(as_text=True))
        self.assertEqual(response.headers['X-Robots-Tag'], 'noindex, follow')


if __name__ == '__main__':
    unittest.main()
