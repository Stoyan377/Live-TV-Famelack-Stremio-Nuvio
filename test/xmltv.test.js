import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import {
  decodeXmlEntities,
  parseXmltvTime,
  parseXmltvAttributes,
  parseXmltvStream,
  guideNameTokens,
  channelKeys,
  createGuideMatcher
} from '../src/xmltv.js';

const SAMPLE_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<!DOCTYPE tv SYSTEM "xmltv.dtd">',
  '<tv generator-info-name="test">',
  '  <channel id="BNT1.bg">',
  '    <display-name lang="bg">БНТ 1</display-name>',
  '    <display-name>БНТ 1 HD</display-name>',
  '    <icon src="https://img.example/bnt1.png"/>',
  '  </channel>',
  '  <channel id="EMPTY.bg"/>',
  '  <channel id="SUB.bg"><display-name>Sub</display-name></channel>',
  '  <programme start="20261226220000 +0200" stop="20261226223000 +0200" channel="BNT1.bg">',
  '    <title lang="bg">Новини &amp; спорт</title>',
  '    <sub-title>Новини</sub-title>',
  '    <desc>Описание &lt;b&gt;test&lt;/b&gt; &#8230;</desc>',
  '    <category lang="bg">Новини</category>',
  '    <category>News</category>',
  '    <icon src="https://img.example/prog.png"/>',
  '  </programme>',
  '  <programme start="20261226223000 +0200" stop="20261226233000 +0200" channel="BNT1.bg">',
  '    <sub-title>Само подзаглавие</sub-title>',
  '  </programme>',
  '  <programme start="not-a-date" stop="20261226233000 +0200" channel="BNT1.bg">',
  '    <title>Bad start</title>',
  '  </programme>',
  '  <programme start="20261226230000 +0000" stop="20261226233000 +0000" channel="SUB.bg"/>',
  '</tv>'
].join('\n');

const SAMPLE_CHANNELS = [
  { id: 'BNT1.bg', names: ['БНТ 1', 'БНТ 1 HD'], icon: 'https://img.example/bnt1.png' },
  { id: 'SUB.bg', names: ['Sub'], icon: '' }
];

const SAMPLE_PROGRAMMES = [
  {
    channel: 'BNT1.bg',
    start: Date.UTC(2026, 11, 26, 20, 0, 0),
    stop: Date.UTC(2026, 11, 26, 20, 30, 0),
    title: 'Новини & спорт',
    subTitle: 'Новини',
    description: 'Описание <b>test</b> …',
    categories: ['Новини', 'News'],
    icon: 'https://img.example/prog.png'
  },
  {
    channel: 'BNT1.bg',
    start: Date.UTC(2026, 11, 26, 20, 30, 0),
    stop: Date.UTC(2026, 11, 26, 21, 30, 0),
    title: 'Само подзаглавие',
    subTitle: 'Само подзаглавие',
    description: '',
    categories: [],
    icon: ''
  },
  {
    channel: 'BNT1.bg',
    start: null,
    stop: Date.UTC(2026, 11, 26, 21, 30, 0),
    title: 'Bad start',
    subTitle: '',
    description: '',
    categories: [],
    icon: ''
  }
];

function chunkedStream(text, size) {
  const buffer = Buffer.from(text, 'utf8');
  async function* generate() {
    for (let at = 0; at < buffer.length; at += size) {
      yield buffer.subarray(at, at + size);
    }
  }
  return Readable.from(generate());
}

function collect() {
  const channels = [];
  const programmes = [];
  return {
    channels,
    programmes,
    handlers: {
      onChannel: (channel) => channels.push(channel),
      onProgramme: (programme) => programmes.push(programme)
    }
  };
}

test('decodeXmlEntities decodes named and numeric entities and leaves unknown ones alone', () => {
  assert.equal(
    decodeXmlEntities('A &amp; B &lt;tag&gt; &quot;q&quot; &apos;a&apos; &#39;x&#x27; &#x2116;'),
    'A & B <tag> "q" \'a\' \'x\' №'
  );
  assert.equal(decodeXmlEntities('&unknown; &amp &nbsp; &#0; &#x110000;'), '&unknown; &amp &nbsp; &#0; &#x110000;');
  assert.equal(decodeXmlEntities(null), '');
  assert.equal(decodeXmlEntities(undefined), '');
  assert.equal(decodeXmlEntities(42), '42');
});

test('parseXmltvTime handles offsets, optional seconds and rejects impossible dates', () => {
  const expected = Date.UTC(2026, 11, 26, 23, 0, 0);
  assert.equal(parseXmltvTime('20261226230000 +0000'), expected);
  assert.equal(parseXmltvTime('20261227010000 +0200'), expected);
  assert.equal(parseXmltvTime('20261227010000 +02:00'), expected);
  assert.equal(parseXmltvTime('20261226180000 -0500'), expected);
  assert.equal(parseXmltvTime('20261226230000 Z'), expected);
  assert.equal(parseXmltvTime('20261226230000Z'), expected);
  assert.equal(parseXmltvTime('202612262300'), expected);
  assert.equal(parseXmltvTime(' 20261226230000 '), expected);
  assert.equal(parseXmltvTime('20251231233000 -0030'), Date.UTC(2026, 0, 1, 0, 0, 0));

  for (const bad of ['', null, undefined, 'not a date', '20261301230000 +0000', '20260230230000 +0000', '20261226246000 +0000', '20261226230000 +2400', '20261226230000 +0060']) {
    assert.equal(parseXmltvTime(bad), null, `expected ${JSON.stringify(bad)} to be rejected`);
  }
});

test('parseXmltvAttributes reads single, double quoted and lowercased attributes', () => {
  const attrs = parseXmltvAttributes('<programme START="20261226230000 +0000" channel=\'BNT1.bg\' catchup="default" catchup-source="?utc={utc}&amp;x=1">');
  assert.deepEqual(attrs, {
    start: '20261226230000 +0000',
    channel: 'BNT1.bg',
    catchup: 'default',
    'catchup-source': '?utc={utc}&x=1'
  });
  assert.deepEqual(parseXmltvAttributes(''), {});
});

test('parseXmltvStream parses tiny byte chunks split across tags and UTF-8 sequences', async () => {
  for (const size of [1, 2, 3, 7, 64, SAMPLE_XML.length]) {
    const collected = collect();
    const counts = await parseXmltvStream(chunkedStream(SAMPLE_XML, size), collected.handlers);
    assert.deepEqual(counts, { channelCount: 2, programmeCount: 3 }, `chunk size ${size}`);
    assert.deepEqual(collected.channels, SAMPLE_CHANNELS, `chunk size ${size}`);
    assert.deepEqual(collected.programmes, SAMPLE_PROGRAMMES, `chunk size ${size}`);
  }
});

test('parseXmltvStream accepts string chunks, real web streams and reader-only streams', async () => {
  const stringParts = [SAMPLE_XML.slice(0, 420), SAMPLE_XML.slice(420, 900), SAMPLE_XML.slice(900)];
  const fromStrings = collect();
  const stringCounts = await parseXmltvStream(Readable.from(stringParts), fromStrings.handlers);
  assert.deepEqual(stringCounts, { channelCount: 2, programmeCount: 3 });
  assert.deepEqual(fromStrings.channels, SAMPLE_CHANNELS);
  assert.deepEqual(fromStrings.programmes, SAMPLE_PROGRAMMES);

  const webStream = new ReadableStream({
    start(controller) {
      const buffer = Buffer.from(SAMPLE_XML, 'utf8');
      for (let at = 0; at < buffer.length; at += 37) controller.enqueue(buffer.subarray(at, at + 37));
      controller.close();
    }
  });
  const fromWeb = collect();
  assert.deepEqual(await parseXmltvStream(webStream, fromWeb.handlers), { channelCount: 2, programmeCount: 3 });
  assert.deepEqual(fromWeb.programmes, SAMPLE_PROGRAMMES);

  // A minimal reader without Symbol.asyncIterator exercises the web-stream adapter.
  const buffer = Buffer.from(SAMPLE_XML, 'utf8');
  let offset = 0;
  let released = 0;
  const readerOnly = {
    getReader() {
      return {
        async read() {
          if (offset >= buffer.length) return { done: true, value: undefined };
          const value = buffer.subarray(offset, offset + 23);
          offset += 23;
          return { done: false, value };
        },
        releaseLock() {
          released += 1;
        }
      };
    }
  };
  const fromReader = collect();
  assert.deepEqual(await parseXmltvStream(readerOnly, fromReader.handlers), { channelCount: 2, programmeCount: 3 });
  assert.deepEqual(fromReader.channels, SAMPLE_CHANNELS);
  assert.equal(released, 1);
});

test('parseXmltvStream rejects missing streams and tolerates callbacks that are omitted', async () => {
  await assert.rejects(() => parseXmltvStream(null), TypeError);
  await assert.rejects(() => parseXmltvStream('not a stream'), TypeError);
  const counts = await parseXmltvStream(chunkedStream(SAMPLE_XML, 50), {});
  assert.deepEqual(counts, { channelCount: 2, programmeCount: 3 });
});

test('guideNameTokens strips country suffixes, transliterates and keeps non-Latin scripts', () => {
  assert.deepEqual(guideNameTokens('BNT 1'), ['bnt', '1']);
  assert.deepEqual(guideNameTokens('БНТ 1.bg'), ['bnt', '1']);
  assert.deepEqual(guideNameTokens('Тянков Ориент.bg'), ['tyankov', 'orient']);
  assert.deepEqual(guideNameTokens('Alpha News HD.us'), ['alpha', 'news', 'hd']);
  assert.deepEqual(guideNameTokens('24 Kitchen.bg'), ['24', 'kitchen']);
  assert.deepEqual(guideNameTokens('Cinéma Delta'), ['cinema', 'delta']);
  assert.deepEqual(guideNameTokens('Chasse&Peche.bg'), ['chasse', 'peche']);
  assert.deepEqual(guideNameTokens('7/8 TV.bg'), ['7', '8', 'tv']);
  assert.deepEqual(guideNameTokens('قناة دبي'), ['قناة', 'دبي']);
  assert.deepEqual(guideNameTokens('翡翠台'), ['翡翠台']);
  assert.deepEqual(guideNameTokens('  .bg '), []);
  assert.deepEqual(guideNameTokens(''), []);
  assert.deepEqual(guideNameTokens(null), []);
});

test('channelKeys builds strict, core, broadcast and transliteration-variant keys', () => {
  assert.deepEqual(channelKeys('BNT 1'), {
    exact: 'bnt1', core: 'bnt1', broadcast: 'bnt1', exactAlt: 'bnt1', coreAlt: 'bnt1', broadcastAlt: 'bnt1'
  });
  assert.deepEqual(channelKeys('Alpha News HD'), {
    exact: 'alphanewshd', core: 'alphanews', broadcast: 'alphanews', exactAlt: 'alphanewshd', coreAlt: 'alphanews', broadcastAlt: 'alphanews'
  });
  assert.deepEqual(channelKeys('Magic TV'), {
    exact: 'magictv', core: 'magictv', broadcast: 'magic', exactAlt: 'magictv', coreAlt: 'magictv', broadcastAlt: 'magic'
  });
  assert.deepEqual(channelKeys('Beta Sports HD'), {
    exact: 'betasportshd', core: 'betasports', broadcast: 'betasports', exactAlt: 'betasportshd', coreAlt: 'betasports', broadcastAlt: 'betasports'
  });
  assert.deepEqual(channelKeys('Gamma Kids Channel'), {
    exact: 'gammakidschannel', core: 'gammakidschannel', broadcast: 'gammakids', exactAlt: 'gammakidschannel', coreAlt: 'gammakidschannel', broadcastAlt: 'gammakids'
  });
  // "folk" is a broadcast word here, so Tiankov Orient Folk lines up with Тянков Ориент.
  assert.deepEqual(channelKeys('Tiankov Orient Folk'), {
    exact: 'tiankovorientfolk', core: 'tiankovorientfolk', broadcast: 'tiankovorient', exactAlt: 'tiankovorientfolk', coreAlt: 'tiankovorientfolk', broadcastAlt: 'tiankovorient'
  });
  assert.deepEqual(channelKeys('Тянков Ориент.bg'), {
    exact: 'tyankovorient', core: 'tyankovorient', broadcast: 'tyankovorient', exactAlt: 'tiankovorient', coreAlt: 'tiankovorient', broadcastAlt: 'tiankovorient'
  });
  // A name made only of quality / broadcast words keeps its tokens as a fallback.
  assert.deepEqual(channelKeys('HD'), {
    exact: 'hd', core: 'hd', broadcast: 'hd', exactAlt: 'hd', coreAlt: 'hd', broadcastAlt: 'hd'
  });
  assert.equal(channelKeys('TV 7').broadcast, '7');
  assert.equal(channelKeys('قناة دبي').exact, 'قناةدبي');

  for (const bad of ['A', '7', '', null, undefined, '  ', '!!!', '.bg']) {
    assert.equal(channelKeys(bad), null, `expected ${JSON.stringify(bad)} to have no keys`);
  }
});

function famelackTargets(pairs) {
  return pairs.map(([nanoId, name]) => ({ nanoId, name }));
}

test('createGuideMatcher binds channels tier by tier and never confuses Magic TV with its variants', () => {
  const matcher = createGuideMatcher(famelackTargets([
    ['bnt1', 'BNT 1'],
    ['beta', 'Beta Sports HD'],
    ['gamma', 'Gamma Kids Channel'],
    ['tiankov', 'Tiankov Orient Folk'],
    ['magic', 'Magic TV'],
    ['tiny', '7']
  ]));
  matcher.addGuideChannel({ id: 'BNT1.bg', names: ['БНТ 1.bg'], icon: 'https://img.example/bnt1.png' });
  matcher.addGuideChannel({ id: 'BetaSports.bg', names: ['Beta Sports.bg'] });
  matcher.addGuideChannel({ id: 'GammaKids.bg', names: ['Gamma Kids.bg'], icon: 'https://img.example/gamma.png' });
  matcher.addGuideChannel({ id: 'TyankovOrient.bg', names: ['Тянков Ориент.bg'], icon: 'https://img.example/tyankov.png' });
  matcher.addGuideChannel({ id: 'MagicTVEnglish.bg', names: ['Magic TV English.bg'], icon: 'https://img.example/magic-en.png' });
  matcher.addGuideChannel({ id: 'MagicTVCyrillic.bg', names: ['Magic TV Cyrillic.bg'] });
  matcher.addGuideChannel({ id: 'Seven.bg', names: ['Седем.bg'] });
  matcher.bind();

  assert.deepEqual([...matcher.binding.entries()], [
    ['BNT1.bg', ['bnt1']],
    ['BetaSports.bg', ['beta']],
    ['GammaKids.bg', ['gamma']],
    ['TyankovOrient.bg', ['tiankov']]
  ]);
  assert.equal(matcher.binding.has('MagicTVEnglish.bg'), false);
  assert.equal(matcher.binding.has('MagicTVCyrillic.bg'), false);
  assert.equal(matcher.binding.has('Seven.bg'), false);

  assert.equal(matcher.iconFor('BNT1.bg'), 'https://img.example/bnt1.png');
  assert.equal(matcher.iconFor('GammaKids.bg'), 'https://img.example/gamma.png');
  assert.equal(matcher.iconFor('TyankovOrient.bg'), 'https://img.example/tyankov.png');
  assert.equal(matcher.iconFor('BetaSports.bg'), '');
  assert.equal(matcher.iconFor('nope'), '');

  // Calling bind() again must not duplicate nanoIds.
  matcher.bind();
  assert.deepEqual(matcher.binding.get('BNT1.bg'), ['bnt1']);
  assert.deepEqual(matcher.binding.get('TyankovOrient.bg'), ['tiankov']);
});

test('createGuideMatcher prefers unused guide channels, then falls back to a used one', () => {
  const shared = famelackTargets([
    ['atv', 'Alpha TV'],
    ['achan', 'Alpha Channel']
  ]);

  const withAlternative = createGuideMatcher(shared);
  withAlternative.addGuideChannel({ id: 'g1', names: ['Alpha TV.bg'] });
  withAlternative.addGuideChannel({ id: 'g2', names: ['Alpha Television.bg'] });
  withAlternative.bind();
  assert.deepEqual([...withAlternative.binding.entries()], [
    ['g1', ['atv']],
    ['g2', ['achan']]
  ]);

  const withoutAlternative = createGuideMatcher(shared);
  withoutAlternative.addGuideChannel({ id: 'g1', names: ['Alpha TV.bg'] });
  withoutAlternative.bind();
  assert.deepEqual([...withoutAlternative.binding.entries()], [
    ['g1', ['atv', 'achan']]
  ]);
});

test('createGuideMatcher lets duplicate Famelack entries share one guide channel', () => {
  const matcher = createGuideMatcher(famelackTargets([
    ['dupeA', 'News One'],
    ['dupeB', 'News One'],
    ['other', 'News Two']
  ]));
  matcher.addGuideChannel({ id: 'NewsOne.bg', names: ['News One.bg'], icon: 'https://img.example/news1.png' });
  matcher.bind();
  assert.deepEqual([...matcher.binding.entries()], [['NewsOne.bg', ['dupeA', 'dupeB']]]);
  matcher.bind();
  assert.deepEqual(matcher.binding.get('NewsOne.bg'), ['dupeA', 'dupeB']);
});

test('createGuideMatcher matches guide channel ids and fills icons from later duplicate entries', () => {
  const matcher = createGuideMatcher(famelackTargets([
    ['bnt1', 'BNT 1'],
    ['btv', 'bTV'],
    ['diema', 'Diema Sport 2 HD'],
    ['magic', 'Magic TV']
  ]));
  matcher.addGuideChannel({ id: 'BNT1.bg', names: [], icon: '' });
  matcher.addGuideChannel({ id: 'BNT1.bg', names: [], icon: 'https://img.example/bnt1.png' });
  matcher.addGuideChannel({ id: '   ', names: ['Ignored'] });
  matcher.addGuideChannel({ id: '', names: ['Ignored too'] });
  matcher.addGuideChannel({ id: 'bTV.bg', names: ['bTV.bg'] });
  matcher.addGuideChannel({ id: 'DiemaSport2.bg', names: ['Диема Спорт 2.bg'] });
  matcher.addGuideChannel({ id: 'MagicTVEnglish.bg', names: ['Magic TV English.bg'] });
  matcher.bind();

  assert.equal(matcher.iconFor('BNT1.bg'), 'https://img.example/bnt1.png');
  assert.deepEqual([...matcher.binding.entries()], [
    ['BNT1.bg', ['bnt1']],
    ['bTV.bg', ['btv']],
    ['DiemaSport2.bg', ['diema']]
  ]);

  // With no usable guide channels at all, binding stays empty.
  const unmatched = createGuideMatcher(famelackTargets([['bnt1', 'BNT 1'], ['tiny', '7']]));
  unmatched.addGuideChannel({ id: 'SomeOther.bg', names: ['Some Other.bg'] });
  unmatched.bind();
  assert.equal(unmatched.binding.size, 0);
});
