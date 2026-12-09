# Ferris the crab as a rigged, animated glTF: geometry, armature, skin weights and clips, all made
# here from numbers, so the asset can be rebuilt and changed without a .blend file.
#
#   /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup \
#       -P apps/ferris/tools/make-ferris.py -- apps/ferris/assets/ferris.glb [--preview DIR] [--blend PATH]
#
# Ferris the Rustacean is by Karen Rustad Tölva, who waived all copyright and related rights to it
# (CC0 1.0, https://rustacean.net). The shapes follow that drawing: a wide domed body with a crown
# of spikes, two big black eyes with a white glint, a small open smile, two round "C" claws, three
# thin legs a side, orange on top and rust-brown underneath.
#
# Blender space: X right (Ferris's left), -Y toward the viewer (his front), Z up, ground at z = 0.
# The exporter turns it into glTF's Y-up, +Z front.
#
# Rig (25 bones): root > body > eye.L/R, mouth, arm_upper > arm_fore > claw > pincer (per side),
# leg{0,1,2}_upper > leg{0,1,2}_lower (per side; 0 = front). Every vertex is weighted explicitly:
# rigid parts to one bone, limb tubes blended across their joints. A low-poly copy of the whole
# body ("FerrisHit", same weights) is for the app's click-through mask.
import bpy
import math
import os
import sys
from mathutils import Euler, Matrix, Quaternion, Vector

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT = os.path.abspath(argv[0] if argv and not argv[0].startswith("--") else "ferris.glb")
opt = lambda k: argv[argv.index(k) + 1] if k in argv else None
PREVIEW = opt("--preview")
BLEND = opt("--blend")

FPS = 30
SIDES = (1, -1)  # +1 = .L (viewer's right, +X), -1 = .R
SFX = {1: "L", -1: "R"}

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.fps = FPS


def clamp(x, a, b):
    return min(b, max(a, x))


def smooth(e0, e1, x):
    t = clamp((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def mix(a, b, t):
    return tuple(a[i] + (b[i] - a[i]) * t for i in range(len(a)))


def hexrgb(h):
    return ((h >> 16 & 255) / 255, (h >> 8 & 255) / 255, (h & 255) / 255)


# ---------------------------------------------------------------------------------- the design
ORANGE = hexrgb(0xF74C00)   # Ferris's orange
TOP = hexrgb(0xF8780A)      # the lighter top of the original's gradient
UNDER = hexrgb(0xA52B00)    # the rust underside
LIMB = hexrgb(0xE64200)     # legs: a touch deeper than the shell
EYE = hexrgb(0x0A0A0A)
GLINT = hexrgb(0xFFFFFF)
MOUTH = hexrgb(0x2A0A04)

BODY_C = Vector((0, 0, 0.60))       # the body's centre (its widest line)
BODY = dict(a=0.88, b=0.60, top=0.70, bot=0.30)  # half-width, half-depth, up, down
SPIKES = dict(n=17, from_deg=-24.0, to_deg=204.0, height=0.14, band=0.24)


def body_core(dx, dy, dz):
    """unit direction → point on the body without spikes (body-local)"""
    c = BODY["bot"] + (BODY["top"] - BODY["bot"]) * smooth(-0.35, 0.35, dz)
    return Vector((BODY["a"] * dx, BODY["b"] * dy, c * dz))


def spike_height(theta):
    """the crown: a row of triangular spikes along the outline, smaller toward its ends"""
    t0, t1, n = math.radians(SPIKES["from_deg"]), math.radians(SPIKES["to_deg"]), SPIKES["n"]
    # theta in (-pi, pi]; the crown runs over the top from the right (-30°) to the left (210°)
    th = theta if theta >= t0 - 1e-9 else theta + 2 * math.pi
    if th < t0 or th > t1:
        return 0.0
    u = (th - t0) / (t1 - t0) * n
    frac = u - math.floor(u)
    tri = 1 - abs(2 * frac - 1)
    ends = smooth(0.0, 2.2, u) * smooth(0.0, 2.2, n - u)
    return SPIKES["height"] * tri * (0.45 + 0.55 * ends)


def body_point(phi, theta):
    """phi: 0 at the front pole (-Y) to pi at the back; theta: angle in the X-Z plane"""
    s = math.sin(phi)
    dx, dy, dz = s * math.cos(theta), -math.cos(phi), s * math.sin(theta)
    p = body_core(dx, dy, dz)
    # a thin frill along the outline: full height within a narrow band of depth, none on the faces
    h = spike_height(theta) * max(0.0, 1 - (dy / SPIKES["band"]) ** 2) ** 2
    p.x += h * math.cos(theta)
    p.z += h * math.sin(theta)
    return p, dz


def body_front(x, z):
    """the front surface's y at body-local (x, z) (spikes are only on the outline)"""
    # solve c(dz)·dz = z for dz, then dy from the unit sphere
    lo, hi = -1.0, 1.0
    for _ in range(50):
        m = (lo + hi) / 2
        c = BODY["bot"] + (BODY["top"] - BODY["bot"]) * smooth(-0.35, 0.35, m)
        if c * m < z:
            lo = m
        else:
            hi = m
    dz = (lo + hi) / 2
    dx = x / BODY["a"]
    dy = -math.sqrt(max(0.0, 1 - dx * dx - dz * dz))
    return BODY["b"] * dy


def front_normal(x, z):
    e = 1e-3
    p = Vector((x, body_front(x, z), z))
    px = Vector((x + e, body_front(x + e, z), z)) - p
    pz = Vector((x, body_front(x, z + e), z + e)) - p
    n = pz.cross(px).normalized()
    return n if n.y < 0 else -n


# ---------------------------------------------------------------------------------- mesh builder
class Part:
    """vertices, faces, material per face, colour and bone weights per vertex"""

    def __init__(self):
        self.v, self.f, self.fm, self.col, self.w = [], [], [], [], []

    def add(self, verts, faces, mat, cols, weights):
        base = len(self.v)
        self.v += [tuple(p) for p in verts]
        self.col += cols
        self.w += weights
        for f in faces:
            self.f.append(tuple(i + base for i in f))
            self.fm.append(mat)


MATS = ["shell", "eye", "glint", "mouth"]


def grid_faces(rows, cols, wrap=True, off=0):
    """quads over a rows×cols vertex grid (cols wraps around)"""
    out = []
    cc = cols if wrap else cols - 1
    for i in range(rows - 1):
        for j in range(cc):
            a, b = off + i * cols + j, off + i * cols + (j + 1) % cols
            c, d = off + (i + 1) * cols + (j + 1) % cols, off + (i + 1) * cols + j
            out.append((a, b, c, d))
    return out


def add_body(m, seg, rings):
    verts, cols = [], []
    for i in range(1, rings):
        phi = math.pi * i / rings
        for j in range(seg):
            theta = -math.pi + 2 * math.pi * j / seg
            p, dz = body_point(phi, theta)
            verts.append(BODY_C + p)
            zt = p.z / (BODY["top"] + SPIKES["height"])
            c = mix(ORANGE, TOP, smooth(0.15, 0.95, zt))
            c = mix(c, UNDER, smooth(-0.30, -0.75, dz))
            cols.append(c)
    faces = grid_faces(rings - 1, seg)
    # the poles
    front, back = len(verts), len(verts) + 1
    verts += [BODY_C + body_core(0, -1, 0), BODY_C + body_core(0, 1, 0)]
    cols += [ORANGE, ORANGE]
    last = (rings - 2) * seg
    for j in range(seg):
        faces.append((front, (j + 1) % seg, j))
        faces.append((back, last + j, last + (j + 1) % seg))
    m.add(verts, faces, 0, cols, [{"body": 1.0}] * len(verts))


def ellipsoid(center, radii, basis, seg, rings):
    """vertices and faces of an ellipsoid; basis = 3x3 matrix (columns: x, y, z axes)"""
    verts = []
    for i in range(1, rings):
        phi = math.pi * i / rings
        for j in range(seg):
            th = 2 * math.pi * j / seg
            local = Vector((radii[0] * math.sin(phi) * math.cos(th), -radii[1] * math.cos(phi), radii[2] * math.sin(phi) * math.sin(th)))
            verts.append(center + basis @ local)
    faces = grid_faces(rings - 1, seg)
    a, b = len(verts), len(verts) + 1
    verts += [center + basis @ Vector((0, -radii[1], 0)), center + basis @ Vector((0, radii[1], 0))]
    last = (rings - 2) * seg
    for j in range(seg):
        faces.append((a, (j + 1) % seg, j))
        faces.append((b, last + j, last + (j + 1) % seg))
    return verts, faces


def basis_facing(n):
    """a basis whose -Y axis is n (an outward normal), X kept horizontal"""
    fy = -n.normalized()
    x = Vector((0, 0, 1)).cross(fy)
    if x.length < 1e-6:
        x = Vector((1, 0, 0))
    x.normalize()
    if x.x < 0:
        x = -x
    z = x.cross(fy).normalized()
    if z.z < 0:
        z = -z
        x = -x
    return Matrix((x, fy, z)).transposed()


EYE_R = (0.118, 0.075, 0.142)
EYES = {s: Vector((s * 0.205, 0, 0.035)) for s in SIDES}  # body-local x, -, z


def eye_frame(s):
    x, z = EYES[s].x, EYES[s].z
    n = front_normal(x, z)
    surf = Vector((x, body_front(x, z), z))
    center = BODY_C + surf + n * (-0.028)
    return center, basis_facing(n)


def add_eyes(m, seg, rings, glints=True):
    for s in SIDES:
        c, B = eye_frame(s)
        v, f = ellipsoid(c, EYE_R, B, seg, rings)
        m.add(v, f, 1, [EYE] * len(v), [{"eye." + SFX[s]: 1.0}] * len(v))
        if not glints:
            continue
        # the glint: up and to the viewer's left on both eyes, as drawn
        gx, gz = -0.036, 0.05
        gy = -EYE_R[1] * math.sqrt(max(0.0, 1 - (gx / EYE_R[0]) ** 2 - (gz / EYE_R[2]) ** 2))
        gc = c + B @ Vector((gx, gy + 0.004, gz))
        gn = (B @ Vector((gx / EYE_R[0] ** 2, gy / EYE_R[1] ** 2, gz / EYE_R[2] ** 2))).normalized()
        v, f = ellipsoid(gc, (0.036, 0.012, 0.046), basis_facing(gn), 16, 8)
        m.add(v, f, 2, [GLINT] * len(v), [{"eye." + SFX[s]: 1.0}] * len(v))


MOUTH_C = dict(z=-0.115, w=0.088, h=0.074)


def add_mouth(m, nr, na):
    """an open smile: a half-disc (flat top, round bottom) laid on the front of the body"""
    verts, cols, faces = [], [], []
    for i in range(nr + 1):
        r = i / nr
        for j in range(na + 1):
            a = math.pi + math.pi * j / na
            x = MOUTH_C["w"] * r * math.cos(a)
            z = MOUTH_C["z"] + MOUTH_C["h"] * r * math.sin(a) + 0.012 * (x / MOUTH_C["w"]) ** 2  # a slight smile on top
            n = front_normal(x, z)
            p = Vector((x, body_front(x, z), z)) + n * 0.006
            verts.append(BODY_C + p)
            cols.append(MOUTH)
    for i in range(nr):
        for j in range(na):
            a, b = i * (na + 1) + j, i * (na + 1) + j + 1
            c, d = (i + 1) * (na + 1) + j + 1, (i + 1) * (na + 1) + j
            faces.append((a, d, c, b))
    m.add(verts, faces, 3, cols, [{"mouth": 1.0}] * len(verts))


def catmull(pts, n):
    """a Catmull-Rom curve through pts, n samples per span"""
    out = []
    P = [pts[0] + (pts[0] - pts[1])] + list(pts) + [pts[-1] + (pts[-1] - pts[-2])]
    for k in range(1, len(P) - 2):
        p0, p1, p2, p3 = P[k - 1], P[k], P[k + 1], P[k + 2]
        for i in range(n):
            t = i / n
            t2, t3 = t * t, t * t * t
            out.append(0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3))
    out.append(pts[-1].copy())
    return out


def tube(m, centers, radii, weights, mat, color, sides, cap0=True, cap1=True, flat=1.0, up=None):
    """a tube through centers with per-sample radius and weights; round end caps"""
    n = len(centers)
    tang = [(centers[min(i + 1, n - 1)] - centers[max(i - 1, 0)]).normalized() for i in range(n)]
    ref = up or Vector((0, 0, 1))
    nrm = ref - tang[0] * ref.dot(tang[0])
    if nrm.length < 1e-4:
        nrm = Vector((0, 1, 0)) - tang[0] * tang[0].y
    nrm.normalize()
    frames = []
    for i in range(n):  # parallel transport
        if i:
            nrm = nrm - tang[i] * nrm.dot(tang[i])
            nrm.normalize()
        frames.append((nrm.copy(), tang[i].cross(nrm).normalized()))
    verts, cols, ws = [], [], []
    for i in range(n):
        a, b = frames[i]
        for j in range(sides):
            th = 2 * math.pi * j / sides
            verts.append(centers[i] + radii[i] * (math.cos(th) * a + flat * math.sin(th) * b))
            cols.append(color)
            ws.append(weights[i])
    faces = grid_faces(n, sides)
    for end, cap in ((0, cap0), (n - 1, cap1)):
        if not cap:
            continue
        # a dome of 3 rings and a pole
        d = -tang[0] if end == 0 else tang[-1]
        a, b = frames[end]
        prev = [end * sides + j for j in range(sides)]
        for k in (1, 2, 3):
            ang = k / 4 * math.pi / 2
            ring = []
            for j in range(sides):
                th = 2 * math.pi * j / sides
                p = centers[end] + radii[end] * (math.cos(ang) * (math.cos(th) * a + flat * math.sin(th) * b) + math.sin(ang) * d)
                ring.append(len(verts))
                verts.append(p)
                cols.append(color)
                ws.append(weights[end])
            for j in range(sides):
                j1 = (j + 1) % sides
                f = (prev[j], prev[j1], ring[j1], ring[j])
                faces.append(f if end == n - 1 else f[::-1])
            prev = ring
        pole = len(verts)
        verts.append(centers[end] + d * radii[end])
        cols.append(color)
        ws.append(weights[end])
        for j in range(sides):
            f = (prev[j], prev[(j + 1) % sides], pole)
            faces.append(f if end == n - 1 else f[::-1])
    m.add(verts, faces, mat, cols, ws)


def blend(a, b, t):
    """weights a→b (t in 0..1)"""
    if t <= 0:
        return {a: 1.0}
    if t >= 1:
        return {b: 1.0}
    return {a: 1 - t, b: t}


def polyline_params(pts):
    out, acc = [0.0], 0.0
    for i in range(1, len(pts)):
        acc += (pts[i] - pts[i - 1]).length
        out.append(acc)
    return out


# ---- limbs (world space, bind pose)
def arm_points(s):
    S = Vector((s * 0.72, -0.04, 0.50))
    E = Vector((s * 1.02, -0.14, 0.40))
    W = Vector((s * 1.18, -0.18, 0.60))
    return S, E, W


CLAW_R = 0.19


def claw_frame(s):
    _, E, W = arm_points(s)
    f = (W - E).normalized()
    up = Vector((0, 0, 1))
    u = (up - f * up.dot(f)).normalized()  # in the claw's plane, away from the ground
    n = f.cross(u)
    C = W + f * (CLAW_R + 0.05)
    return C, f, u, n


# the gap between the jaws opens toward GAP (degrees in the claw plane; 0 = straight out, 90 = up)
GAP = 72.0
HINGE = 152.0
FIXED = (180.0, 360 + GAP - 22.0)   # palm + fixed jaw: from the wrist, under and round to the gap
MOVING = (HINGE, GAP + 24.0)        # moving jaw: from the hinge over the top to the gap


def claw_point(s, deg, inset=0.0):
    C, f, u, n = claw_frame(s)
    a = math.radians(deg)
    return C + (CLAW_R - inset) * (math.cos(a) * f + math.sin(a) * u)


def hinge_point(s):
    return claw_point(s, HINGE, 0.01)


def add_arms(m, sides, along):
    for s in SIDES:
        S, E, W = arm_points(s)
        x = SFX[s]
        pts = catmull([S, E, W], along)
        t = polyline_params(pts)
        tE = polyline_params([S, E, W])[1]
        radii, ws = [], []
        for i, p in enumerate(pts):
            u = t[i] / t[-1]
            radii.append(0.096 - 0.018 * u)
            ws.append(blend("arm_upper." + x, "arm_fore." + x, smooth(tE - 0.07, tE + 0.07, t[i])))
        tube(m, pts, radii, ws, 0, LIMB, sides)
        C, f, u, n = claw_frame(s)
        # palm + fixed jaw
        k = max(8, along * 3)
        a0, a1 = FIXED
        pts = [claw_point(s, a0 + (a1 - a0) * i / k) for i in range(k + 1)]
        radii = []
        for i in range(k + 1):
            v = i / k
            radii.append(0.04 + 0.10 * (1 - smooth(0.0, 1.0, v)) ** 0.8 + 0.018 * math.sin(math.pi * v))
        radii[-1] = 0.022
        tube(m, pts, radii, [{"claw." + x: 1.0}] * len(pts), 0, ORANGE, sides, flat=0.78, up=n)
        # moving jaw
        a0, a1 = MOVING
        pts = [claw_point(s, a0 + (a1 - a0) * i / k, 0.006) for i in range(k + 1)]
        radii = [0.078 * (1 - v) ** 0.75 + 0.022 for v in (i / k for i in range(k + 1))]
        tube(m, pts, radii, [{"pincer." + x: 1.0}] * len(pts), 0, ORANGE, sides, flat=0.78, up=n)


LEG_Y = (-0.18, 0.06, 0.28)


def leg_points(s, i):
    y = LEG_Y[i]
    H = Vector((s * 0.60, y * 0.8, 0.40))
    K = Vector((s * (0.84 + 0.05 * i), y * 1.2 - 0.02, 0.50 - 0.02 * i))
    T = Vector((s * (0.96 + 0.09 * i), y * 1.45 - 0.04, 0.0))
    return H, K, T


def add_legs(m, sides, along):
    for s in SIDES:
        for i in range(3):
            H, K, T = leg_points(s, i)
            x = f"{i}_upper.{SFX[s]}", f"{i}_lower.{SFX[s]}"
            pts = catmull([H, K, T], along)
            t = polyline_params(pts)
            tK = polyline_params([H, K, T])[1]
            radii, ws = [], []
            for k, p in enumerate(pts):
                if t[k] <= tK:
                    r = 0.068 - 0.01 * t[k] / tK
                else:
                    v = (t[k] - tK) / (t[-1] - tK)
                    r = 0.058 * (1 - v) ** 0.8 + 0.008
                radii.append(r)
                ws.append(blend("leg" + x[0], "leg" + x[1], smooth(tK - 0.05, tK + 0.05, t[k])))
            tube(m, pts, radii, ws, 0, LIMB, sides)


def build(m, hi):
    if hi:
        add_body(m, 320, 38)
        add_eyes(m, 36, 18)
        add_mouth(m, 6, 24)
        add_arms(m, 18, 14)
        add_legs(m, 12, 12)
    else:
        add_body(m, 96, 12)
        add_eyes(m, 10, 6, glints=False)
        add_arms(m, 6, 4)
        add_legs(m, 5, 3)


# ---------------------------------------------------------------------------------- armature
def bone_specs():
    """name → (head, tail, parent, connected)"""
    B = {}
    B["root"] = (Vector((0, 0, 0)), Vector((0, 0, 0.3)), None, False)
    B["body"] = (BODY_C.copy(), BODY_C + Vector((0, 0, 0.5)), "root", False)
    for s in SIDES:
        x = SFX[s]
        c, _ = eye_frame(s)
        B["eye." + x] = (c, c + Vector((0, -0.14, 0)), "body", False)
        S, E, W = arm_points(s)
        C, f, u, n = claw_frame(s)
        B["arm_upper." + x] = (S, E, "body", False)
        B["arm_fore." + x] = (E, W, "arm_upper." + x, True)
        B["claw." + x] = (W, C, "arm_fore." + x, True)
        h = hinge_point(s)
        mid = claw_point(s, (MOVING[0] + MOVING[1]) / 2)
        B["pincer." + x] = (h, h + (mid - h).normalized() * 0.12, "claw." + x, False)
        for i in range(3):
            H, K, T = leg_points(s, i)
            B[f"leg{i}_upper.{x}"] = (H, K, "body", False)
            B[f"leg{i}_lower.{x}"] = (K, T, f"leg{i}_upper.{x}", True)
    mz = MOUTH_C["z"] - MOUTH_C["h"] * 0.4
    mc = BODY_C + Vector((0, body_front(0, mz), mz))
    B["mouth"] = (mc, mc + Vector((0, -0.08, 0)), "body", False)
    return B


arm_data = bpy.data.armatures.new("FerrisRig")
rig = bpy.data.objects.new("Ferris", arm_data)
scene.collection.objects.link(rig)
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode="EDIT")
SPECS = bone_specs()
for name, (h, t, parent, conn) in SPECS.items():
    eb = arm_data.edit_bones.new(name)
    eb.head, eb.tail = h, t
    eb.roll = 0.0
for name, (h, t, parent, conn) in SPECS.items():
    if parent:
        eb = arm_data.edit_bones[name]
        eb.parent = arm_data.edit_bones[parent]
        eb.use_connect = conn
bpy.ops.object.mode_set(mode="OBJECT")


# ---------------------------------------------------------------------------------- materials
def material(name, rough, metal=0.0, coat=0.0, emit=0.0):
    mat = bpy.data.materials.new(name)
    nt = mat.node_tree if mat.node_tree else None
    if nt is None:
        mat.use_nodes = True
        nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = metal
    if coat and "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = coat
    attr = nt.nodes.new("ShaderNodeVertexColor")
    attr.layer_name = "Col"
    nt.links.new(attr.outputs["Color"], bsdf.inputs["Base Color"])
    if emit:
        nt.links.new(attr.outputs["Color"], bsdf.inputs["Emission Color"])
        bsdf.inputs["Emission Strength"].default_value = emit
    return mat


MATERIALS = {
    "shell": material("FerrisShell", 0.46, coat=0.0),
    "eye": material("FerrisEye", 0.12),
    "glint": material("FerrisGlint", 0.5, emit=1.0),
    "mouth": material("FerrisMouth", 0.7),
}


def make_object(name, hi):
    part = Part()
    build(part, hi)
    me = bpy.data.meshes.new(name)
    me.from_pydata(part.v, [], part.f)
    me.update()
    used = sorted(set(part.fm))
    slot = {mi: k for k, mi in enumerate(used)}
    for mi in used:
        me.materials.append(MATERIALS[MATS[mi]])
    for k, poly in enumerate(me.polygons):
        poly.material_index = slot[part.fm[k]]
        poly.use_smooth = True
    ca = me.color_attributes.new("Col", "BYTE_COLOR", "POINT")
    for i, c in enumerate(part.col):
        ca.data[i].color_srgb = (c[0], c[1], c[2], 1.0)
    me.color_attributes.active_color = ca
    ob = bpy.data.objects.new(name, me)
    scene.collection.objects.link(ob)
    groups = {}
    for i, w in enumerate(part.w):
        for bone, wt in w.items():
            if bone not in groups:
                groups[bone] = ob.vertex_groups.new(name=bone)
            groups[bone].add([i], wt, "REPLACE")
    ob.parent = rig
    mod = ob.modifiers.new("Armature", "ARMATURE")
    mod.object = rig
    print(f"[ferris] {name}: {len(part.v)} vertices, {len(part.f)} faces, {len(groups)} bones used")
    return ob


body_ob = make_object("FerrisBody", True)
hit_ob = make_object("FerrisHit", False)
hit_ob.data.materials.clear()
hit_mat = material("FerrisHitProxy", 1.0)
hit_ob.data.materials.append(hit_mat)


# ---------------------------------------------------------------------------------- posing
PB = rig.pose.bones
REST_Q = {b.name: b.bone.matrix_local.to_quaternion() for b in PB}
REST_M = {b.name: b.bone.matrix_local.to_3x3() for b in PB}


def world_axes_to_local_scale(name, sc):
    """a scale given along world axes (x, y, z) → along the bone's own axes (axis-aligned bones)"""
    R = REST_M[name]
    out = [1.0, 1.0, 1.0]
    for i in range(3):
        col = Vector((R[0][i], R[1][i], R[2][i]))
        k = max(range(3), key=lambda k: abs(col[k]))
        out[i] = sc[k]
    return out


def apply_pose(pose):
    """pose: bone → dict(r=(x°, y°, z°) about rest-space world axes, t=(x,y,z), s=(x,y,z))"""
    for pb in PB:
        p = pose.get(pb.name, {})
        q = Euler([math.radians(a) for a in p.get("r", (0, 0, 0))], "XYZ").to_quaternion()
        Rq = REST_Q[pb.name]
        pb.rotation_mode = "QUATERNION"
        pb.rotation_quaternion = Rq.inverted() @ q @ Rq
        pb.location = REST_M[pb.name].inverted() @ Vector(p.get("t", (0, 0, 0)))
        pb.scale = world_axes_to_local_scale(pb.name, p.get("s", (1, 1, 1)))


def add(pose, bone, r=None, t=None, s=None):
    p = pose.setdefault(bone, {})
    if r is not None:
        o = p.get("r", (0, 0, 0))
        p["r"] = tuple(o[i] + r[i] for i in range(3))
    if t is not None:
        o = p.get("t", (0, 0, 0))
        p["t"] = tuple(o[i] + t[i] for i in range(3))
    if s is not None:
        o = p.get("s", (1, 1, 1))
        p["s"] = tuple(o[i] * s[i] for i in range(3))


# Rotation conventions (rest-space world axes, degrees). For a limb on side s (+1 = +X):
#   about Y by -s·a   lifts it (tip up) by a      about Z by s·a   swings it backward by a
# An arm: arm_upper about Y lifts the whole arm; arm_fore about Y raises the claw.
def lift(pose, bone, s, a):
    add(pose, bone, r=(0, -s * a, 0))


def swing(pose, bone, s, a):
    add(pose, bone, r=(0, 0, s * a))


def pinch(pose, s, a):
    """open the moving jaw by a degrees (negative closes it)"""
    add(pose, "pincer." + SFX[s], r=tuple(-s * a * c for c in (0, 1, 0)))


def claws_up(pose, s, up=1.0):
    """the iconic pose: claws raised beside the body (Ferris waving hello)"""
    x = SFX[s]
    lift(pose, "arm_upper." + x, s, 8 * up)
    lift(pose, "arm_fore." + x, s, 34 * up)
    lift(pose, "claw." + x, s, 10 * up)


def base(t=0.0):
    p = {}
    for s in SIDES:
        claws_up(p, s)
    return p


def ss(x):
    return math.sin(2 * math.pi * x)


def cs(x):
    return math.cos(2 * math.pi * x)


def env(t, a, b, fade=0.18):
    """0 → 1 → 0 envelope over [a, b] with eased edges"""
    return smooth(a, a + fade, t) * (1 - smooth(b - fade, b, t))


# ---- clips: name → (duration s, loop, f(t) → pose)
def idle(t):
    T = 3.0
    u = t / T
    p = base()
    add(p, "body", t=(0, 0, 0.012 * ss(u)), s=(1 + 0.006 * ss(u), 1, 1 + 0.014 * ss(u)))
    for s in SIDES:
        x = SFX[s]
        lift(p, "arm_upper." + x, s, 3 * ss(u + (0.1 if s > 0 else 0.35)))
        lift(p, "arm_fore." + x, s, 4 * ss(u + (0.2 if s > 0 else 0.45)))
        pinch(p, s, 6 + 6 * ss(2 * u + (0 if s > 0 else 0.3)))
        for i in range(3):
            lift(p, f"leg{i}_upper.{x}", s, -1.0 * ss(u))  # legs give as the body breathes
    return p


def walk(t):
    T = 0.6
    u = t / T
    p = base()
    add(p, "body", t=(0, 0, 0.018 * abs(ss(u))), r=(0, 3 * ss(u), 0))
    for s in SIDES:
        x = SFX[s]
        lift(p, "arm_fore." + x, s, 6 * ss(u * 2 + 0.1))
        pinch(p, s, 10 + 8 * ss(u * 2))
        for i in range(3):
            ph = u + (0.5 if (i + (s > 0)) % 2 else 0.0)  # alternating tripods
            up = max(0.0, ss(ph))
            lift(p, f"leg{i}_upper.{x}", s, 22 * up)
            lift(p, f"leg{i}_lower.{x}", s, -12 * up)
            swing(p, f"leg{i}_upper.{x}", s, 14 * cs(ph))
    return p


def wave(t):
    T = 2.0
    e = env(t, 0.0, T, 0.3)
    p = base()
    s = 1
    x = SFX[s]
    lift(p, "arm_upper." + x, s, 34 * e)
    lift(p, "arm_fore." + x, s, 30 * e)
    swing(p, "arm_fore." + x, s, 0)
    add(p, "claw." + x, r=(0, -s * 28 * e * ss(t * 2.2), 0))
    pinch(p, s, e * (14 + 14 * ss(t * 4.4)))
    add(p, "body", r=(0, -5 * e, 0), t=(0.02 * e, 0, 0.01 * e))
    lift(p, "arm_fore.R", -1, -6 * e)
    return p


def snap(t):
    T = 1.3
    e = env(t, 0.0, T, 0.22)
    p = base()
    k = clamp((t - 0.2) / 0.9, 0, 1)
    clack = max(0.0, ss(k * 3)) if 0 < k < 1 else 0.0
    for s in SIDES:
        x = SFX[s]
        lift(p, "arm_upper." + x, s, 10 * e)
        swing(p, "arm_upper." + x, s, -26 * e)   # claws forward
        lift(p, "arm_fore." + x, s, 8 * e)
        pinch(p, s, e * (36 * clack - 12 * (1 - clack)))
    add(p, "body", t=(0, 0, 0.03 * e * clack), s=(1, 1, 1 + 0.03 * clack * e))
    return p


def dance(t):
    T = 1.6
    u = t / T
    p = base()
    add(p, "root", t=(0.07 * ss(u), 0, 0.05 * abs(ss(u * 2))))
    add(p, "body", r=(0, 9 * ss(u), 4 * ss(u * 2)), s=(1, 1, 1 - 0.04 * abs(cs(u * 2))))
    for s in SIDES:
        x = SFX[s]
        pump = ss(u * 2 + (0 if s > 0 else 0.5))
        lift(p, "arm_upper." + x, s, 22 + 16 * pump)
        lift(p, "arm_fore." + x, s, 18 + 14 * pump)
        pinch(p, s, 20 + 20 * ss(u * 4))
        for i in range(3):
            ph = u * 2 + (0.5 if (i + (s > 0)) % 2 else 0.0)
            lift(p, f"leg{i}_upper.{x}", s, 14 * max(0.0, ss(ph)) - 4 * s * ss(u))
    return p


def hop(t):
    T = 1.0
    p = base()
    crouch = env(t, 0.0, 0.26, 0.12)
    air = clamp((t - 0.22) / 0.46, 0, 1)
    h = 4 * air * (1 - air) if 0 < air < 1 else 0.0
    land = env(t, 0.64, 0.92, 0.1)
    add(p, "root", t=(0, 0, 0.42 * h - 0.05 * crouch - 0.04 * land))
    add(p, "body", s=(1 + 0.06 * (crouch + land), 1, 1 - 0.1 * (crouch + land) + 0.08 * h))
    for s in SIDES:
        x = SFX[s]
        lift(p, "arm_upper." + x, s, 30 * h - 6 * crouch)
        lift(p, "arm_fore." + x, s, 24 * h)
        pinch(p, s, 34 * h)
        for i in range(3):
            lift(p, f"leg{i}_upper.{x}", s, 12 * crouch + 10 * land - 16 * h)
            lift(p, f"leg{i}_lower.{x}", s, 10 * h)
    return p


def sleep(t):
    T = 4.0
    u = t / T
    p = {}
    br = ss(u)
    add(p, "root", t=(0, 0, -0.16))
    add(p, "body", r=(4, 0, 0), s=(1 + 0.012 * br, 1, 1 + 0.03 * br))
    for s in SIDES:
        x = SFX[s]
        # claws tucked in front, resting on the ground
        lift(p, "arm_upper." + x, s, -6)
        swing(p, "arm_upper." + x, s, -40)
        lift(p, "arm_fore." + x, s, -8)
        add(p, "arm_fore." + x, r=(0, 0, -s * 30))
        pinch(p, s, -6)
        for i in range(3):
            lift(p, f"leg{i}_upper.{x}", s, 15)   # body down: legs splay
            lift(p, f"leg{i}_lower.{x}", s, -4)
        add(p, "eye." + x, s=(1.05, 1, 0.07))
    add(p, "mouth", s=(0.7, 1, 0.35))
    return p


def surprise(t):
    T = 0.9
    p = base()
    k = clamp(t / 0.35, 0, 1)
    up = math.sin(math.pi * k) if k < 1 else 0.0
    e = env(t, 0.0, T, 0.12)
    add(p, "root", t=(0, 0.06 * e, 0.2 * up))
    add(p, "body", r=(-6 * e, 0, 0), s=(1 - 0.04 * up, 1, 1 + 0.08 * up))
    for s in SIDES:
        x = SFX[s]
        lift(p, "arm_upper." + x, s, 42 * e)
        lift(p, "arm_fore." + x, s, 20 * e)
        pinch(p, s, 42 * e)
        for i in range(3):
            lift(p, f"leg{i}_upper.{x}", s, -14 * up)
        add(p, "eye." + x, s=(1 + 0.22 * e, 1, 1 + 0.28 * e))
    add(p, "mouth", s=(1.1, 1, 1 + 0.8 * e))
    return p


def dangle(t):
    T = 0.8
    u = t / T
    p = base()
    add(p, "body", r=(0, 4 * ss(u), 0))
    for s in SIDES:
        x = SFX[s]
        lift(p, "arm_upper." + x, s, 20 + 14 * ss(u * 2 + (0 if s > 0 else 0.5)))
        lift(p, "arm_fore." + x, s, 10 + 10 * ss(u * 2 + 0.2))
        pinch(p, s, 20 + 18 * ss(u * 4))
        for i in range(3):
            ph = u * 2 + i * 0.33 + (0.5 if s > 0 else 0)
            lift(p, f"leg{i}_upper.{x}", s, -22 + 16 * ss(ph))
            lift(p, f"leg{i}_lower.{x}", s, -10 + 14 * ss(ph + 0.25))
        add(p, "eye." + x, s=(1.12, 1, 1.18))
    add(p, "mouth", s=(1.0, 1, 1.5))
    return p


def land(t):
    T = 0.6
    p = base()
    k = env(t, 0.0, 0.5, 0.08)
    add(p, "root", t=(0, 0, -0.06 * k))
    add(p, "body", s=(1 + 0.08 * k, 1, 1 - 0.14 * k))
    for s in SIDES:
        x = SFX[s]
        lift(p, "arm_upper." + x, s, -10 * k)
        for i in range(3):
            lift(p, f"leg{i}_upper.{x}", s, 12 * k)
    return p


def rest(t):
    return base()


CLIPS = {
    "rest": (1.0, rest),
    "idle": (3.0, idle),
    "walk": (0.6, walk),
    "wave": (2.0, wave),
    "snap": (1.3, snap),
    "dance": (1.6, dance),
    "hop": (1.0, hop),
    "sleep": (4.0, sleep),
    "surprise": (0.9, surprise),
    "dangle": (0.8, dangle),
    "land": (0.6, land),
}

rig.animation_data_create()
actions = []
for name, (dur, fn) in CLIPS.items():
    act = bpy.data.actions.new(name)
    act.use_fake_user = True
    rig.animation_data.action = act
    frames = max(2, round(dur * FPS))
    for fr in range(frames + 1):
        apply_pose(fn(min(dur, fr / FPS)))
        for pb in PB:
            pb.keyframe_insert("rotation_quaternion", frame=fr + 1, group=pb.name)
            pb.keyframe_insert("location", frame=fr + 1, group=pb.name)
            pb.keyframe_insert("scale", frame=fr + 1, group=pb.name)
    actions.append(act)
rig.animation_data.action = bpy.data.actions["rest"]
apply_pose(rest(0))
scene.frame_start, scene.frame_end = 1, 1 + round(4.0 * FPS)

# ---------------------------------------------------------------------------------- export
os.makedirs(os.path.dirname(OUT), exist_ok=True)
bpy.ops.object.select_all(action="DESELECT")
for ob in (rig, body_ob, hit_ob):
    ob.select_set(True)
bpy.ops.export_scene.gltf(
    filepath=OUT,
    export_format="GLB",
    use_selection=True,
    export_yup=True,
    export_apply=False,
    export_skins=True,
    export_animations=True,
    export_animation_mode="ACTIONS",
    export_force_sampling=True,
    export_optimize_animation_size=True,
    export_vertex_color="MATERIAL",
    export_materials="EXPORT",
    export_rest_position_armature=True,
)
print(f"[ferris] wrote {OUT} ({os.path.getsize(OUT) / 1024:.0f} KiB), clips: {', '.join(CLIPS)}")
if BLEND:
    bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(BLEND))

# ---------------------------------------------------------------------------------- previews
if PREVIEW:
    os.makedirs(PREVIEW, exist_ok=True)
    hit_ob.hide_render = True
    world = bpy.data.worlds.new("w")
    scene.world = world
    world.use_nodes = True if world.node_tree is None else world.use_nodes
    bg = world.node_tree.nodes.get("Background")
    bg.inputs["Color"].default_value = (0.8, 0.82, 0.86, 1)
    bg.inputs["Strength"].default_value = 0.7
    sun = bpy.data.objects.new("key", bpy.data.lights.new("key", "SUN"))
    sun.data.energy = 3.0
    sun.rotation_euler = Euler((math.radians(50), math.radians(-25), math.radians(-30)))
    scene.collection.objects.link(sun)
    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    cam.data.lens = 70
    scene.collection.objects.link(cam)
    scene.camera = cam
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x, scene.render.resolution_y = 640, 480
    scene.render.film_transparent = False
    scene.view_settings.view_transform = "Standard"

    def look(eye, target=Vector((0, 0, 0.6))):
        cam.location = eye
        d = target - eye
        cam.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()

    shots = [("front", Vector((0, -8.5, 1.9)), "rest", 0), ("three-quarter", Vector((5.5, -6.5, 2.4)), "rest", 0),
             ("side", Vector((8.5, 0, 1.4)), "rest", 0), ("top", Vector((0, -3.0, 8.5)), "rest", 0)]
    shots += [(f"clip-{n}", Vector((1.6, -8.5, 1.9)), n, f) for n, f in
              (("idle", 0.75), ("walk", 0.15), ("wave", 0.8), ("snap", 0.45), ("dance", 0.4), ("hop", 0.45), ("sleep", 1.0),
               ("surprise", 0.3), ("dangle", 0.2), ("land", 0.15))]
    for tag, eye, clip, t in shots:
        rig.animation_data.action = bpy.data.actions[clip]
        scene.frame_set(1 + round(t * FPS))
        look(eye)
        scene.render.filepath = os.path.join(PREVIEW, tag + ".png")
        bpy.ops.render.render(write_still=True)
    print(f"[ferris] previews in {PREVIEW}")
