"""Pioneer Display: an original, cap-only face for the printed project plates.

Outlines use a 100-unit drawing board, y down. q marks a quadratic control
point; / starts a counter. Run with standard Python, no installed font needed.
"""

from pathlib import Path
from struct import pack, unpack


def oval(x, y, w, h):
    # Two quadratic arcs per quadrant. Combining adjacent off-curve points
    # gives TrueType an implicit on-curve midpoint.
    return [(x + w / 2, y, 1), *[
        (x + (.5 + a / 2) * w, y + (.5 + b / 2) * h, 0) for a, b in (
            (.4142, -1), (1, -.4142), (1, .4142), (.4142, 1),
            (-.4142, 1), (-1, .4142), (-1, -.4142), (-.4142, -1),
        )]]


# The diagonal of A meets a vertical rail. R has a forked leg and a very
# small optical gap before A. The round forms overshoot both rails by 1%.
letters = {
    'A': (91, '0,100 65,0 90,0 90,100 65,100 65,41 28,100'),
    'B': (76, '1,0 44,0 q70,0 q70,25 q70,39 59,45 q75,50 75,70 q75,100 42,100 1,100 / 26,21 26,37 36,37 q46,37 46,29 q46,21 36,21 / 26,57 26,79 38,79 q50,79 50,68 q50,57 38,57'),
    'C': (98, '97,37 71,37 q64,23 50,23 q26,23 26,50 q26,77 50,77 q65,77 71,63 97,63 q89,101 50,101 q29,101 q1,73 1,50 q1,27 q29,-1 50,-1 q89,-1 97,37'),
    'D': (88, '1,0 37,0 q60,0 q87,26 87,50 q87,74 q60,100 37,100 1,100 / 26,23 26,77 36,77 q61,77 61,50 q61,23 36,23'),
    'E': (62, '1,0 61,0 61,22 26,22 26,38 56,38 56,60 26,60 26,78 61,78 61,100 1,100'),
    'F': (62, '1,0 61,0 61,23 26,23 26,40 57,40 57,63 26,63 26,100 1,100'),
    'G': (103, '99,32 70,32 q63,23 51,23 q26,23 26,50 q26,78 52,78 q71,78 75,64 47,64 47,44 102,44 102,50 q102,72 q74,101 51,101 q29,101 q1,73 1,50 q1,27 q29,-1 51,-1 q85,-1 99,32'),
    'H': (85, '1,0 26,0 26,38 59,38 59,0 84,0 84,100 59,100 59,61 26,61 26,100 1,100'),
    'I': (27, '1,0 26,0 26,100 1,100'),
    'J': (69, '43,0 68,0 68,63 q68,101 34,101 q1,101 1,65 25,65 q25,79 34,79 q43,79 43,65'),
    'K': (87, '1,0 26,0 26,41 54,0 83,0 47,49 86,100 55,100 26,59 26,100 1,100'),
    'L': (58, '1,0 26,0 26,77 57,77 57,100 1,100'),
    'M': (109, '1,0 30,0 54.5,58 79,0 108,0 108,100 84,100 84,47 62,100 47,100 25,47 25,100 1,100'),
    'N': (89, '1,0 24,0 64,58 64,0 88,0 88,100 65,100 25,42 25,100 1,100'),
    'O': (102, [oval(.5, -1, 101, 102), oval(26, 23, 50, 54)[::-1]]),
    'P': (75, '1,0 38,0 q74,0 74,34 q74,69 38,69 26,69 26,100 1,100 / 26,22 26,47 36,47 q49,47 49,34 q49,22 36,22'),
    'Q': (103, [oval(.5, -1, 101, 102), oval(26, 23, 50, 54)[::-1],
                [(48, 60, 1), (72, 60, 1), (103, 100, 1), (78, 100, 1)]]),
    'R': (82, '1,0 38,0 q75,0 75,34 q75,56 55,63 81,100 51,100 26,62 26,100 1,100 / 26,22 26,48 36,48 q50,48 50,35 q50,22 36,22'),
    'S': (74, '71,30 47,30 q46,20 36,20 q27,20 27,28 q27,34 46,40 q73,48 73,69 q73,101 37,101 q2,101 1,67 26,67 q27,80 38,80 q48,80 48,71 q48,65 30,59 q3,51 3,30 q3,-1 37,-1 q70,-1 71,30'),
    'T': (73, '0,0 73,0 73,23 49,23 49,100 24,100 24,23 0,23'),
    'U': (83, '1,0 26,0 26,59 q26,78 41.5,78 q57,78 57,59 57,0 82,0 82,60 q82,101 41.5,101 q1,101 1,60'),
    'V': (95, '0,0 27,0 48,64 69,0 95,0 59,100 36,100'),
    'W': (126, '0,0 26,0 39,60 52,0 74,0 87,60 100,0 126,0 100,100 76,100 63,43 50,100 26,100'),
    'X': (91, '1,0 31,0 46,28 61,0 90,0 60,48 91,100 62,100 45,70 29,100 0,100 31,48'),
    'Y': (91, '0,0 28,0 46,37 64,0 91,0 58,61 58,100 33,100 33,61'),
    'Z': (76, '3,0 75,0 75,19 32,77 75,77 75,100 1,100 1,80 43,23 3,23'),
}
figures = {
    '0': [oval(1, -1, 76, 102), oval(25, 21, 28, 58)[::-1]],
    '1': '8,29 34,0 56,0 56,100 31,100 31,33 8,56',
    '2': '4,36 q4,-1 40,-1 q74,-1 74,30 q74,46 58,61 40,78 74,78 74,100 4,100 4,82 42,45 q50,37 50,30 q50,20 39,20 q27,20 27,36',
    '3': '6,29 q7,-1 40,-1 q71,-1 71,27 q71,40 60,46 q75,51 75,69 q75,101 39,101 q4,101 3,68 27,68 q28,80 39,80 q51,80 51,69 q51,58 35,58 32,58 32,39 36,39 q48,39 48,29 q48,20 39,20 q30,20 29,29',
    '4': '1,60 42,0 66,0 66,59 76,59 76,79 66,79 66,100 43,100 43,79 1,79 / 23,59 43,59 43,29',
    '5': '14,0 69,0 69,22 32,22 30,36 q36,32 45,32 q76,32 76,65 q76,101 39,101 q9,101 3,73 28,73 q31,81 40,81 q52,81 52,66 q52,52 39,52 q32,52 27,58 6,58',
    '6': '39,0 67,0 43,33 q76,32 76,65 q76,101 39,101 q2,101 2,66 q2,52 15,34 / 39,79 q52,79 52,66 q52,53 39,53 q26,53 26,66 q26,79 39,79',
    '7': '5,0 75,0 75,20 38,100 11,100 49,22 5,22',
    '8': '15,46 q6,40 6,27 q6,-1 39,-1 q72,-1 72,27 q72,40 63,46 q76,54 76,69 q76,101 39,101 q2,101 2,69 q2,54 15,46 / 39,39 q49,39 49,29 q49,19 39,19 q29,19 29,29 q29,39 39,39 / 39,81 q52,81 52,69 q52,57 39,57 q26,57 26,69 q26,81 39,81',
}


def outline(spec):
    if not isinstance(spec, str):
        return spec
    paths = []
    for contour in spec.split('/'):
        pts = []
        for point in contour.split():
            x, y = map(float, point.lstrip('q').split(','))
            pts.append((x, y, int(not point.startswith('q'))))
        if pts[-1] == pts[0]:
            pts.pop()
        paths.append(pts)
    return paths


figures['9'] = [[(78-x, 100-y, flag) for x, y, flag in path] for path in outline(figures['6'])]
letters.update({key: (78, spec) for key, spec in figures.items()})
letters.update({' ': (33, []), '.': (29, [oval(2, 75, 25, 25)]),
                ':': (33, [oval(4, 22, 25, 25), oval(4, 75, 25, 25)]),
                '/': (61, '42,0 61,0 19,100 0,100'), '-': (54, '4,42 50,42 50,61 4,61')})


def p(fmt, *values):
    return pack('>' + fmt, *values)


def padded(data):
    return data + b'\0' * (-len(data) % 4)


def checksum(data):
    return sum(unpack('>' + str((len(data)+3)//4) + 'I', padded(data))) & 0xffffffff


def make_glyph(width, spec):
    paths = outline(spec)
    advance = round((width + 1.6) * 7.5)
    if not paths:
        return b'', p('Hh', advance, 0)
    points, ends = [], []
    for path in paths:
        points.extend((round((x+.8)*7.5), round((100-y)*7.5), flag) for x, y, flag in path)
        ends.append(len(points)-1)
    xs, ys, flags = zip(*points)
    header = p('5h', len(paths), min(xs), min(ys), max(xs), max(ys))
    data = header + p(f'{len(ends)}HH', *ends, 0) + bytes(flags)
    for axis in (xs, ys):
        data += p(f'{len(axis)}h', axis[0], *(b-a for a,b in zip(axis, axis[1:])))
    return padded(data), p('Hh', advance, min(xs))


def build():
    chars = sorted(letters)
    glyphs = [make_glyph(74, '2,0 72,0 72,100 2,100 / 9,7 9,93 65,93 65,7')]
    glyphs.extend(make_glyph(*letters[ch]) for ch in chars)
    n = len(glyphs)
    loca = [0]
    for body, _ in glyphs:
        loca.append(loca[-1] + len(body))
    tables = {'glyf': b''.join(g[0] for g in glyphs), 'hmtx': b''.join(g[1] for g in glyphs),
              'loca': p(f'{n+1}I', *loca)}
    v = 0x10000
    tables['head'] = p('4I2H2Q4h3H2h', v, v, 0, 0x5f0f3cf5, 3, 1000, 3849897600, 3849897600,
                       0, -8, 980, 758, 1, 8, 2, 1, 0)
    tables['hhea'] = p('I3hH11hH', v, 875, -125, 0, 980, 0, 0, 980, 1, 0, 0, 0, 0, 0, 0, 0, n)
    tables['maxp'] = p('I14H', v, n, 64, 4, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0)
    tables['post'] = p('II2h5I', 0x30000, 0, -55, 45, 0, 0, 0, 0, 0)
    tables['OS/2'] = p('Hh3H11h', 4, 565, 900, 5, 0, 650, 600, 0, 75, 650, 600, 0, 350, 60, 285, 0) + \
        bytes([2, 11, 10, 4, 2, 2, 3, 3, 2, 4]) + p('4I', 1, 0, 0, 0) + b'RMP ' + \
        p('3H3h2H2I2h3H', 0xa0, 32, 90, 875, -125, 0, 875, 125, 1, 0, 550, 750, 0, 32, 1)
    # Three contiguous code ranges; no ASCII holes get mapped to .notdef.
    ranges = [(32,32),(45,58),(65,90),(65535,65535)]
    fmt = p('7H',4,48,0,8,8,2,0) + p('5H',*(b for a,b in ranges),0) + p('4H',*(a for a,b in ranges))
    fmt += p('4h',*(chars.index(chr(a))+1-a for a,b in ranges[:-1]),1) + bytes(8)
    tables['cmap'] = p('4HI',0,1,3,1,12) + fmt
    # The left slope of A leaves space under an overhang, but its vertical
    # right edge needs normal bearings. Don't tighten the entire alphabet.
    # E/T is the break in the two-part masthead, even when printed solid.
    pairs = {'VA': -202, 'TA': -136, 'PA': -105, 'YA': -142, 'FA': -77,
             'LT': -103, 'LO': -23, 'ET': 52, 'RA': 12}
    ids = {ch: i for i, ch in enumerate(chars, 1)}
    records = b''.join(p('HHh', ids[a], ids[b], value) for (a, b), value in sorted(pairs.items()))
    selector = len(pairs).bit_length() - 1
    search = 6 << selector
    tables['kern'] = p('9H', 0, 1, 0, 14 + len(records), 1,
                       len(pairs), search, selector, len(records) - search) + records
    labels = {1: 'Pioneer Display', 2: 'Black', 3: 'RhineMusic:PioneerDisplay:1.000',
              4:'Pioneer Display Black', 5:'Version 1.000', 6:'PioneerDisplay-Black'}
    name = p('3H', 0, len(labels), 6 + 12*len(labels))
    strings = b''
    for num, label in labels.items():
        raw = label.encode('utf-16-be')
        name += p('6H',3,1,0x409,num,len(raw),len(strings))
        strings += raw
    tables['name'] = name + strings
    directory = p('I4H', v,len(tables),128,3,len(tables)*16-128)
    payload, offsets = b'', {}
    for tag, data in sorted(tables.items()):
        off = offsets[tag] = 12 + len(tables)*16 + len(payload)
        directory += tag.encode() + p('III',checksum(data),off,len(data))
        payload += padded(data)
    face = bytearray(directory + payload)
    fix = offsets['head']+8
    face[fix:fix+4] = p('I', (0xb1b0afba-checksum(face)) & 0xffffffff)
    return face


if __name__ == '__main__':
    target = Path(__file__).resolve().parents[1]/'src/assets/style/trail-print/pioneer-display.ttf'
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(build())
