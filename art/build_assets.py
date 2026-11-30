"""Build, render and export the four INVERT assets with Blender 4.5 LTS."""

import argparse
from math import cos, pi, sin
from pathlib import Path
import sys

import bmesh
import bpy
from mathutils import Vector


ROOT = Path(__file__).resolve().parents[1]
TEXTURES = ROOT / "public/textures"
MODELS = ROOT / "public/models"
PREVIEWS = ROOT / "art/previews"


def point(xyz):
    x, y, z = xyz
    return Vector((x, -z, y))


def color(hexadecimal):
    srgb = [int(hexadecimal[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return tuple(c / 12.92 if c < .04045 else ((c + .055) / 1.055) ** 2.4 for c in srgb) + (1,)


def material(name, tint, metallic=0, roughness=.4, *, coat=0, glow=0, alpha=1):
    mat = bpy.data.materials.new(name)
    mat.diffuse_color = (*color(tint)[:3], alpha)
    mat.use_backface_culling = alpha == 1
    mat.use_nodes = True
    shader = mat.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = color(tint)
    shader.inputs["Metallic"].default_value = metallic
    shader.inputs["Roughness"].default_value = roughness
    shader.inputs["Coat Weight"].default_value = coat
    shader.inputs["Coat Roughness"].default_value = .16
    shader.inputs["Emission Color"].default_value = color(tint)
    shader.inputs["Emission Strength"].default_value = glow
    shader.inputs["Alpha"].default_value = alpha
    if alpha < 1:
        mat.surface_render_method = "BLENDED"
    return mat


def texture(mat, filename, socket, *, normal_strength=None):
    nodes = mat.node_tree.nodes
    links = mat.node_tree.links
    shader = nodes.get("Principled BSDF")
    image = bpy.data.images.load(str(TEXTURES / filename), check_existing=True)
    image.colorspace_settings.name = "sRGB" if socket == "Base Color" else "Non-Color"
    image.pack()
    image_node = nodes.new("ShaderNodeTexImage")
    image_node.image = image
    source = image_node.outputs["Color"]
    if normal_strength is not None:
        normal = nodes.new("ShaderNodeNormalMap")
        normal.inputs["Strength"].default_value = normal_strength
        links.new(source, normal.inputs["Color"])
        source = normal.outputs["Normal"]
    links.new(source, shader.inputs[socket])


def wing_center_y(wing, span):
    for left, right in zip(wing, wing[1:]):
        if span <= right[0]:
            progress = (span - left[0]) / (right[0] - left[0])
            return left[2] + (right[2] - left[2]) * progress
    return wing[-1][2]


def palette(rival=False, track=False):
    accent = "ff2a85" if rival else "00f5d4"
    hot = "ffb703" if rival or track else "a7fff2"
    carbon = material("Matte Carbon Chassis", "20262c", .06, .54)
    texture(carbon, "carbon-albedo.jpg", "Base Color")
    texture(carbon, "carbon-normal.jpg", "Normal", normal_strength=.65)
    texture(carbon, "carbon-roughness.jpg", "Roughness")
    titanium = material("Dark Brushed Titanium Engine Housing", "404d5e", .87, .43)
    texture(titanium, "titanium-normal.jpg", "Normal", normal_strength=.6)
    texture(titanium, "titanium-roughness.jpg", "Roughness")
    worn = material("Scuffed Machined Alloy", "627382", .9, .53)
    texture(worn, "edge-wear-roughness.jpg", "Roughness")
    return {
        "carbon": carbon,
        "metal": titanium,
        "worn": worn,
        "accent": material("Glossy Anodized Accent", accent, .67, .23, coat=.46),
        "ceramic": material("Ceramic Armor", "615467" if rival else "a5bacb", .25, .4, coat=.17),
        "glass": material("Smoked Canopy Glass", "263446" if rival else "233f52", .36, .12, coat=.75),
        "void": material("Recessed Graphite", "10151d", .28, .44),
        "glow": material("Emissive Thruster Cores", accent, .13, .28, glow=3),
        "hot": material("Secondary Emitter", hot, .12, .31, glow=2.5),
        "ink": material("Race Livery", "ddeaf1" if rival else "172637", .1, .47),
        "plasma": material("Translucent Plasma Field", "ff7a32", .1, .28, glow=1.8, alpha=.16),
    }


def activate(obj):
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj


def mesh(name, vertices, faces, mat, uv=None, smooth=False):
    data = bpy.data.meshes.new(name)
    data.from_pydata([point(v) for v in vertices], [], faces)
    data.update()
    obj = bpy.data.objects.new(name, data)
    bpy.context.collection.objects.link(obj)
    data.materials.append(mat)
    layer = data.uv_layers.new(name="UVMap")
    for poly in data.polygons:
        poly.use_smooth = smooth
        for i in poly.loop_indices:
            x, y, z = vertices[data.loops[i].vertex_index]
            layer.data[i].uv = uv[poly.index][i - poly.loop_start] if uv else (
                (x + .29 * z) * 1.4, (y + .73 * z) * 1.4
            )
    editable = bmesh.new()
    editable.from_mesh(data)
    bmesh.ops.recalc_face_normals(editable, faces=list(editable.faces))
    editable.to_mesh(data)
    editable.free()
    return obj


def bevel(obj, width):
    mod = obj.modifiers.new("Machined edge radius", "BEVEL")
    mod.width = width
    mod.segments = 3
    mod.harden_normals = True
    normal = obj.modifiers.new("Weighted panel normals", "WEIGHTED_NORMAL")
    normal.keep_sharp = True


def rings(name, sections, mat, *, sides=16, shape=1, axis="z", subdiv=0, closed=False):
    """A loft of elliptical or rounded-rectangular sections with a longitudinal UV seam."""
    def section_vertex(section, angle):
        longitudinal, a, b, radius_a, radius_b = section
        c, s = cos(angle), sin(angle)
        u = a + (abs(c) ** shape) * (1 if c >= 0 else -1) * radius_a
        v = b + (abs(s) ** shape) * (1 if s >= 0 else -1) * radius_b
        return (u, v, longitudinal) if axis == "z" else (longitudinal, v, u)

    verts = [section_vertex(section, 2 * pi * i / sides) for section in sections for i in range(sides)]
    faces, uv = [], []
    for j in range(len(sections) if closed else len(sections) - 1):
        after = (j + 1) % len(sections)
        along = sections[j][0] * 1.1
        next_along = sections[after][0] * 1.1
        if closed:
            along, next_along = j / len(sections), (j + 1) / len(sections)
        for i in range(sides):
            after_i = (i + 1) % sides
            faces.append((j * sides + i, j * sides + after_i, after * sides + after_i, after * sides + i))
            u, next_u = i * (2 / sides), (i + 1) * (2 / sides)
            uv.append(((u, along), (next_u, along), (next_u, next_along), (u, next_along)))
    if not closed:
        for j in (0, len(sections) - 1):
            faces.append(tuple(j * sides + i for i in range(sides)))
            uv.append(tuple((.5 + .49 * cos(2 * pi * i / sides), .5 + .49 * sin(2 * pi * i / sides)) for i in range(sides)))
    obj = mesh(name, verts, faces, mat, uv, smooth=True)
    if subdiv:
        sub = obj.modifiers.new("Curvature", "SUBSURF")
        sub.levels = subdiv
        sub.render_levels = subdiv
    return obj


def panel(name, outline, mat, depth=.06, radius=.023, axis="y"):
    offset = {"x": (depth, 0, 0), "y": (0, depth, 0), "z": (0, 0, depth)}[axis]
    back = [tuple(v - d for v, d in zip(vertex, offset)) for vertex in outline]
    n = len(outline)
    faces = [tuple(range(n)), tuple(range(n, n * 2))]
    faces.extend((i, (i + 1) % n, (i + 1) % n + n, i + n) for i in range(n))
    obj = mesh(name, outline + back, faces, mat)
    bevel(obj, radius)
    return obj


def rail(name, coords, mat, radius=.018, sides=6):
    points = [Vector(v) for v in coords]
    verts = []
    for i, p in enumerate(points):
        tangent = (points[min(i + 1, len(points) - 1)] - points[max(0, i - 1)]).normalized()
        up = Vector((0, 1, 0))
        if abs(tangent.dot(up)) > .96:
            up = Vector((0, 0, 1))
        n = tangent.cross(up).normalized()
        b = tangent.cross(n).normalized()
        for k in range(sides):
            t = 2 * pi * k / sides
            verts.append(tuple(p + radius * (n * cos(t) + b * sin(t))))
    faces = [tuple(range(sides)), tuple(range(len(verts) - sides, len(verts)))]
    for i in range(len(points) - 1):
        for j in range(sides):
            k = (j + 1) % sides
            faces.append((i * sides + j, i * sides + k, (i + 1) * sides + k, (i + 1) * sides + j))
    return mesh(name, verts, faces, mat, smooth=True)


def stencil(body, xyz, size, mat, *, bottom=False):
    curve = bpy.data.curves.new(body, "FONT")
    curve.body = body
    curve.size = size
    curve.space_character = 1.22
    curve.align_x = "CENTER"
    curve.resolution_u = 2
    obj = bpy.data.objects.new(body, curve)
    bpy.context.collection.objects.link(obj)
    obj.location = point(xyz)
    obj.rotation_euler.z = pi if bottom else 0
    if bottom:
        obj.rotation_euler.y = pi
    curve.materials.append(mat)
    activate(obj)
    bpy.ops.object.convert(target="MESH")
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)


def exhaust(x, y, z, m, small=False):
    r = .29 if small else .34
    profile = [(0, .78), (-.24, 1), (-.31, 1), (-.35, .91), (-.35, .72),
               (-.29, .66), (-.06, .47), (-.06, .61)]
    rings("Hollow vector nozzle", [(z + dz, x, y, r * k, r * k) for dz, k in profile],
          m["worn"], sides=24, closed=True)
    rings("Thruster aperture", [(z - .09, x, y, r * .46, r * .46),
          (z - .075, x, y, r * .49, r * .49)], m["glow"], sides=24)
    for i in range(8):
        a = i * pi / 4
        u, v = x + r * .92 * cos(a), y + r * .92 * sin(a)
        rail("Piezo actuator", [(u, v, z - .27), (u, v, z - .12), (x + (u-x)*.8, y + (v-y)*.8, z + .05)],
             m["metal"], .028)


def interceptor(rival):
    m = palette(rival)
    body = [(-2.48, 0, 0, .34, .14), (-2.3, 0, 0, .68, .24),
            (-1.55, 0, .015, .84, .36), (-.70, 0, .02, .72, .38),
            (.18, 0, .04, .59, .34), (.96, 0, .005, .46, .26),
            (1.50, 0, -.055, .26, .14), (1.79, 0, -.08, .13, .063),
            (1.93, 0, -.08, .04, .026)]
    if rival:
        body = body[:-2] + [(2.16, 0, -.055, .16, .12), (2.68, 0, -.08, .025, .027)]
    rings("Continuous carbon monocoque", body, m["carbon"], shape=.64, subdiv=2)
    rings("Inset canopy gasket", [(-1.38, 0, .29, .14, .04), (-1.14, 0, .353, .37, .069),
          (-.69, 0, .362, .414, .084), (-.12, 0, .35, .36, .087),
          (.45, 0, .296, .25, .057), (.77, 0, .24, .09, .023),
          (.83, 0, .23, .03, .015)], m["void"], shape=.8, subdiv=2)
    rings("Recessed smoked canopy", [(-1.29, 0, .32, .08, .024), (-1.13, 0, .379, .30, .082),
          (-.66, 0, .413, .344, .135), (-.17, 0, .40, .298, .124),
          (.38, 0, .32, .201, .072), (.71, 0, .263, .077, .02),
          (.76, 0, .252, .026, .012)], m["glass"], shape=.82, subdiv=2)
    for side in (-1, 1):
        def half(coords):
            return [(side * x, y, z) for x, y, z in coords]

        if rival:
            wing = [(.50, -.39, .01, 1.49, .25), (.81, -.45, .025, 1.46, .24),
                    (1.27, -.8, .075, 1.15, .17), (1.70, -1.29, .14, .89, .13),
                    (2.24, -1.86, .23, .65, .078), (2.69, -2.40, .36, .36, .043),
                    (2.79, -2.55, .395, .07, .022)]
        else:
            wing = [(.48, -.61, .025, 1.51, .235), (.77, -.64, .018, 1.47, .236),
                    (1.08, -.86, .006, 1.28, .19), (1.39, -1.11, -.025, 1.06, .135),
                    (1.80, -1.46, -.015, .82, .086), (2.12, -1.78, .04, .58, .055),
                    (2.23, -1.96, .06, .075, .023)]
        rings("Swept delta wing" if rival else "Filleted swept winglet",
              [(x * side, z, y, chord, thickness) for x, z, y, chord, thickness in wing],
              m["carbon"], axis="x", shape=.63, subdiv=2)
        armor = ([(.53,.224,.78),(.90,.237,.69),(1.40,.22,.15),(2.63,.38,-2.44),
                  (2.36,.34,-2.49),(1.82,.254,-1.77),(1.13,.235,-1.49),(.69,.246,-.77)] if rival else
                 [(.55,.239,.75),(.83,.235,.62),(1.22,.171,.27),(2.12,.107,-1.89),
                  (1.88,.116,-1.96),(1.44,.151,-1.44),(.88,.24,-1.35),(.64,.262,-.90)])
        for flip in (-1, 1):
            clearance = .115 if rival and flip == -1 else .036
            def skin(coords, lift=0):
                return half([(x, y + clearance + lift if flip == 1
                              else 2 * wing_center_y(wing, x) - y - clearance - lift, z)
                             for x,y,z in coords])

            panel("Beveled ceramic armor panel", skin(armor), m["ceramic"], (.079 + clearance) * flip, .027)
            rail("Anodized panel piping", skin(armor[1:5], .006),
                 m["accent"], .024)
            rail("Wingtip position lighting",
                 skin(armor[2:5], .011),
                 m["glow"], .011)
            x0 = .88 if rival else .82
            for i in range(5):
                z = -1.20 + i * .115
                rail("Vented heat sink", skin([(x0, .254, z),
                     (x0 + .27, .219, z - .19)]), m["void"], .032)
                rail("Titanium vent lip", skin([(x0, .270, z - .026),
                     (x0 + .24, .231, z - .199)]), m["metal"], .009)
        canopy_edge = [(.21,.39,-1.12),(.342,.433,-.69),(.294,.425,-.20),(.176,.374,.31)]
        rail("Black canopy frame", half(canopy_edge), m["void"], .015)
        rail("Anodized canopy latch", half(canopy_edge[1:3]), m["accent"], .007)
        split = [(x, y + .013, z) for x,y,z in armor]
        rail("Ceramic service panel seam", half([split[5],(1.12,.214,-.96),(.96,.205,-.54)]), m["metal"], .009)

        if not rival:
            horn = [(0.23,.77,.008,.37,.20),(.70,.69,-.009,.34,.185),
                    (1.10,.62,-.038,.29,.15),(1.65,.68,-.076,.256,.109),
                    (2.10,.80,-.094,.204,.09),(2.49,.85,-.118,.147,.069),
                    (2.70,.82,-.135,.059,.036),(2.74,.81,-.139,.016,.02)]
            rings("Split-nose intake prong", [(z, side*x, y, w, h) for z,x,y,w,h in horn],
                  m["metal"], shape=.65, subdiv=2)
            rings("Inset intake throat", [(2.13,side*.79,-.031,.092,.027),
                  (2.47,side*.847,-.066,.093,.024),(2.615,side*.83,-.095,.056,.014)],
                  m["void"], sides=12, shape=.72, subdiv=1)
            for i in range(3):
                z = 2.30 + .085 * i
                y = -.045 - .009 * i
                rail("Split intake grille", half([(.79,y,z),(.88,y-.004,z+.019)]), m["metal"], .011)
            rail("Prong position strip", half([(.79,.024,1.66),(.89,-.012,2.10),
                 (.925,-.059,2.49),(.863,-.101,2.66)]), m["glow"], .011)
        else:
            rail("Forward upper intake trim", half([(.34,.255,.75),(.26,.204,1.24),
                 (.17,.125,1.83),(.064,.015,2.58)]), m["accent"], .026)

        nacelle_x = 1.08 if rival else 1.04
        rings("Brushed turbine nacelle", [
              (-2.36,side*nacelle_x,-.018,.265,.233),(-2.23,side*nacelle_x,-.014,.334,.30),
              (-1.89,side*(nacelle_x-.03),.021,.365,.33),
              (-1.43,side*(nacelle_x-.11),.036,.309,.261),
              (-.98,side*(nacelle_x-.23),.051,.206,.173),
              (-.66,side*(nacelle_x-.28),.036,.085,.085)],
              m["metal"], shape=.83, subdiv=2)
        exhaust(side * nacelle_x, -.025, -2.30, m, small=rival)

        for flip in (-1, 1):
            skid_x = .53 if rival else .58
            rings("Recessed magnetic repulsor module", [(-1.24,side*skid_x,flip*.31,.09,.045),
                  (-.95,side*skid_x,flip*.363,.16,.076),(-.39,side*skid_x,flip*.384,.155,.077),
                  (.21,side*skid_x,flip*.343,.118,.055),(.48,side*skid_x,flip*.307,.048,.033)],
                  m["worn"], sides=12, shape=.55, subdiv=1)
            for i in range(5):
                z = -.87 + .225 * i
                rail("Magnetic field cell", half([(skid_x-.074,flip*.445,z),
                     (skid_x+.071,flip*.443,z-.043)]), m["hot"] if i in (0,4) else m["glow"], .015)
        lower = [(.40,-.23,.69),(.62,-.32,.23),(.86,-.65,-.87),(.84,-.625,-1.15),
                 (.61,-.41,-1.41),(.43,-.25,-1.62)]
        panel("Keel-mounted magnetic repulsor fin", half(lower), m["metal"], .085*side, .036, axis="x")
        rail("Repulsor power strip", half(lower[1:5]), m["glow"], .023)
        rail("Exposed aft coolant return", half([(.72,-.14,-1.46),(.62,-.16,-1.72),
             (.78,-.17,-2.04),(.94,-.17,-2.14)]), m["accent"], .037)

    panel("Armored belly spline", [(-.30,-.302,.67),(0,-.325,.94),(.30,-.302,.67),
          (.37,-.414,-.39),(.24,-.406,-1.51),(-.24,-.406,-1.51),(-.37,-.414,-.39)],
          m["metal"], -.08, .04)
    for x in (-.25,.25):
        rail("Ventral keel running light", [(x*.81,-.326,.69),(x,-.4,.16),
             (x*1.2,-.434,-.59),(x*.94,-.416,-1.46)], m["glow"], .017)
    if rival:
        for x in (-.43, 0, .43):
            blade = [(x,.24,-.96),(x,.78,-2.00),(x,.74,-2.25),(x,.225,-2.43)]
            panel("Swept vertical stabilizer", blade, m["metal"], .073, .035, axis="x")
            rail("Tri-fin spine light", blade[:3], m["hot"], .018)
    else:
        rail("Canopy roll spine", [(0,.331,-1.28),(0,.414,-1.01),(0,.427,-.91)], m["accent"], .028)
    stencil("R-27" if rival else "I-01", (0,-.431,-.78), .17, m["glow"], bottom=True)
    stencil("R-27" if rival else "I-01", (0,.352,-1.72), .21, m["ink"] if rival else m["hot"])


def track(barrier):
    m = palette(track=True)
    span = 3.2 if barrier else 3.56
    floor = -1.02 if barrier else -2.71
    for side in (-1,1):
        def front(coords, depth):
            return [(side*x, y, depth) for x,y in coords]
        if barrier:
            frame = [(span-.38,floor),(span+.24,floor),(span+.37,floor+.30),
                     (span+.25,.62),(span-.03,1.02),(span-.46,.89),
                     (span-.68,.49),(span-.63,-.68)]
            skin = [(span-.33,-.88),(span+.12,-.79),(span+.24,-.59),
                    (span+.13,.53),(span-.11,.84),(span-.42,.73),(span-.53,.39)]
        else:
            frame = [(span-.74,floor),(span+.19,floor),(span+.40,floor+.55),
                     (span+.21,.97),(span-.18,1.79),(span-1.12,2.39),
                     (span-1.53,2.31),(span-1.80,1.96),(span-1.49,1.76),
                     (span-.75,1.24),(span-.49,.62),(span-.53,-2.17)]
            skin = [(span-.67,-2.52),(span+.05,-2.50),(span+.25,-2.15),(span+.07,.96),
                    (span-.27,1.57),(span-1.12,2.15),(span-1.26,1.92),(span-.82,1.48),
                    (span-.44,.73),(span-.34,-1.83)]
        panel("Load-bearing magnetic frame", front(frame, .41), m["metal"], .82, .095, axis="z")
        for face in (-1,1):
            panel("Segmented outer armor", front(skin, face*.461), m["ceramic"], face*.076, .046, axis="z")
            rail("Anodized structural rail", front(skin[1:6], face*.495), m["accent"], .044)
            rail("Status emitter rail", front(skin[2:6], face*.527), m["hot"] if barrier else m["glow"], .021)
            for i in range(5):
                y = floor+.28+.16*i
                panel("Machined bracket inset", front([(span-.42,y),(span-.10,y+.10),
                      (span+.13,y+.10),(span-.02,y-.035)], face*.512), m["worn"], face*.04, .014, axis="z")
            for i in range(3):
                y = floor+.44+.16*i
                rail("Bracket status indicator", front([(span-.54,y),(span-.37,y+.05)],face*.55), m["hot"], .019)
        ring_r = .26 if barrier else .34
        ring_y = .48 if barrier else 1.43
        ring_x = side*(span-.37 if barrier else span-.53)
        for face in (-1,1):
            z = face*.54
            rings("Field node bezel", [(z,ring_x,ring_y,ring_r,ring_r),
                  (z+face*.07,ring_x,ring_y,ring_r*.88,ring_r*.88)], m["void"], sides=22)
            for i in range(3):
                y = ring_y + (i-1)*.098
                rail("Field node aperture", [(ring_x-.13,y,z+face*.079),(ring_x+.13,y,z+face*.079)],
                     m["hot"] if barrier else m["glow"], .022)
    if barrier:
        inner = span-.56
        for i in range(4):
            y = -.60 + i*.395
            rail("Plasma filament", [(-inner,y,.02),(-inner*.56,y+.046,-.03),(0,y,0),
                 (inner*.56,y-.046,.03),(inner,y,-.02)], m["hot"], .018 if i in (0,3) else .009, sides=5)
        mesh("Translucent plasma ribbon", [(-inner,-.60,0),(inner,-.60,0),(inner,.585,0),(-inner,.585,0)],
             [(0,1,2,3)], m["plasma"])
    else:
        panel("Tapered timing gantry", [(-2.19,2.37,.34),(-1.34,2.70,.34),
              (1.34,2.70,.34),(2.19,2.37,.34),(1.87,1.97,.34),(1.12,2.15,.34),
              (-1.12,2.15,.34),(-1.87,1.97,.34)], m["metal"], .68, .082, axis="z")
        for face in (-1,1):
            z = face*.402
            panel("Timing gantry fascia", [(-1.86,2.37,z),(-1.25,2.61,z),(1.25,2.61,z),
                  (1.86,2.37,z),(1.60,2.13,z),(1.09,2.22,z),(-1.09,2.22,z),(-1.60,2.13,z)],
                  m["void"], face*.095, .06, axis="z")
            rail("Checkpoint lightbar", [(-1.58,2.26,z*1.13),(-1.06,2.40,z*1.13),
                 (1.06,2.40,z*1.13),(1.58,2.26,z*1.13)], m["glow"], .055)
            for i in range(5):
                x = -.50 + i * .25
                rail("Timing indicator", [(x,2.515,z*1.16),(x+.12,2.515,z*1.16)], m["hot"], .023)


def aim(obj, target):
    obj.rotation_euler = (point(target) - obj.location).to_track_quat("-Z", "Y").to_euler()


def studio(is_track):
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 16
    scene.cycles.use_denoising = True
    scene.render.resolution_x = 1040
    scene.render.resolution_y = 760 if not is_track else 700
    scene.render.image_settings.file_format = "PNG"
    scene.render.resolution_percentage = 100
    scene.view_settings.view_transform = "AgX"
    world = bpy.data.worlds.new("Blue-black studio")
    world.use_nodes = True
    world.node_tree.nodes.get("Background").inputs["Color"].default_value = (.033,.051,.085,1)
    world.node_tree.nodes.get("Background").inputs["Strength"].default_value = .55
    scene.world = world
    for name, xyz, power, size, shade in [
        ("Large skylight", (0,6,3), 1800, 5.5, (.85,.94,1)),
        ("Warm edge", (-5,2,-4), 1250, 4, (1,.80,.62)),
        ("Blue edge", (4,1,-5), 1350, 4, (.47,.72,1)),
        ("Underside softbox", (0,-5,-1), 1500, 5, (.64,.81,1)),
        ("Nose bounce", (3,-.9,6), 710, 3, (1,.96,.88)),
    ]:
        lamp = bpy.data.lights.new(name, "AREA")
        lamp.energy, lamp.shape, lamp.size, lamp.color = power, "DISK", size, shade
        obj = bpy.data.objects.new(name, lamp)
        scene.collection.objects.link(obj)
        obj.location = point(xyz)
        aim(obj, (0,0,0))
    camera = bpy.data.objects.new("Asset review", bpy.data.cameras.new("Asset review"))
    scene.collection.objects.link(camera)
    scene.camera = camera
    camera.data.type = "ORTHO"
    scene.use_nodes = True
    comp = scene.node_tree
    comp.nodes.clear()
    source = comp.nodes.new("CompositorNodeRLayers")
    glare = comp.nodes.new("CompositorNodeGlare")
    glare.glare_type = "FOG_GLOW"
    glare.quality = "HIGH"
    glare.inputs["Threshold"].default_value = 1.7
    glare.inputs["Strength"].default_value = .55
    output = comp.nodes.new("CompositorNodeComposite")
    comp.links.new(source.outputs["Image"], glare.inputs["Image"])
    comp.links.new(glare.outputs["Image"], output.inputs["Image"])
    return camera


def frame(camera):
    scene = bpy.context.scene
    bpy.context.view_layer.update()
    into_camera = camera.matrix_world.inverted()
    coords = [into_camera @ obj.matrix_world @ v.co
              for obj in scene.objects if obj.type == "MESH" for v in obj.data.vertices]
    left, right = min(v.x for v in coords), max(v.x for v in coords)
    bottom, top = min(v.y for v in coords), max(v.y for v in coords)
    aspect = scene.render.resolution_x / scene.render.resolution_y
    camera.data.ortho_scale = 1.16 * max(right - left, (top - bottom) * aspect)
    midpoint = Vector(((left + right) * .5, (bottom + top) * .5, 0))
    camera.location += camera.matrix_world.to_3x3() @ midpoint


def optimize_meshes(slug):
    """Apply the modeling modifiers and batch geometry by material before export."""
    by_material = {}
    for obj in list(bpy.context.scene.objects):
        activate(obj)
        for modifier in list(obj.modifiers):
            bpy.ops.object.modifier_apply(modifier=modifier.name)
        if not obj.data.uv_layers:
            obj.data.uv_layers.new(name="UVMap")
        by_material.setdefault(obj.data.materials[0], []).append(obj)
    root = bpy.data.objects.new(slug, None)
    bpy.context.collection.objects.link(root)
    for mat, objects in by_material.items():
        bpy.ops.object.select_all(action="DESELECT")
        for obj in objects:
            obj.select_set(True)
        obj = objects[0]
        bpy.context.view_layer.objects.active = obj
        if len(objects) > 1:
            bpy.ops.object.join()
        obj.name = mat.name
        obj.data.name = mat.name
        obj.parent = root


def run(slug, review, export, quick):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    is_track = slug.startswith("track")
    if is_track:
        track(slug == "track-barrier")
    else:
        interceptor(slug == "rival-craft")
    optimize_meshes(slug)
    if review:
        camera = studio(is_track)
        scene = bpy.context.scene
        if quick:
            scene.cycles.samples = 5
            scene.render.resolution_percentage = 65
        for name, xyz in [
            ("three-quarter", (5,3.15,9) if is_track else (5.3,4.2,7.4)),
            ("underside", (-4,-2.6,9) if is_track else (-5,-3.9,-7.5)),
        ]:
            camera.location = point(xyz)
            aim(camera, (0,0,0))
            frame(camera)
            scene.render.filepath = str(PREVIEWS / f"{slug}-{name}.png")
            bpy.ops.render.render(write_still=True)
    if export:
        for obj in list(bpy.context.scene.objects):
            if obj.type == "MESH" and any(face.loop_total > 4 for face in obj.data.polygons):
                activate(obj)
                triangulate = obj.modifiers.new("Triangulate caps for tangent export", "TRIANGULATE")
                triangulate.min_vertices = 5
                triangulate.keep_custom_normals = True
                bpy.ops.object.modifier_apply(modifier=triangulate.name)
        bpy.ops.object.select_all(action="DESELECT")
        for obj in bpy.context.scene.objects:
            obj.select_set(obj.type in {"MESH", "EMPTY"})
        bpy.ops.export_scene.gltf(
            filepath=str(MODELS / f"{slug}.glb"), export_format="GLB",
            use_selection=True, export_yup=True, export_texcoords=True,
            export_normals=True, export_tangents=True, export_animations=False,
            export_draco_mesh_compression_enable=True,
            export_draco_mesh_compression_level=7,
        )


def main():
    slugs = ("player-craft", "rival-craft", "track-gate", "track-barrier")
    parser = argparse.ArgumentParser()
    parser.add_argument("--asset", action="append", choices=slugs)
    parser.add_argument("--review", action="store_true")
    parser.add_argument("--export", action="store_true")
    parser.add_argument("--quick", action="store_true")
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else [])
    if not (args.review or args.export):
        parser.error("select --review, --export, or both")
    MODELS.mkdir(parents=True, exist_ok=True)
    PREVIEWS.mkdir(parents=True, exist_ok=True)
    for slug in args.asset or slugs:
        run(slug, args.review, args.export, args.quick)


if __name__ == "__main__":
    main()
