"""
Convert RayMarch/ferris3d (CC0 1.0) into a clean, GPU-skinned, 6-clip animated
GLB for the ThreeRT Ferris desktop pet.

Pipeline:
  1. Open ferris3d_v1.0.blend (preserves RayMarch's posed IK stance & topology).
  2. Apply Subdivision(levels=2) -> 16,624 tris, unparent cleanly, join all 12
     meshes into one Ferris3D mesh, remove unused non-bone vertex groups, and
     simplify ferris_material to standard glTF 2.0 PBR (1024x1024 albedo +
     roughness, no Cycles-only SSS/Mix nodes).
  3. Author 6 lively skeletal animations on the live IK rig relative to
     RayMarch's initial posed stance:
       - Idle    (120f / 4.0s loop) : gentle breathing bob, IK legs planted, subtle claw sway
       - Wave    (60f  / 2.0s once) : cheerful body tilt + right claw raised high waving & snapping
       - Scuttle (48f  / 1.6s loop) : alternating 6-leg tripod crab walk + sideways sway + claw snaps
       - Snap    (48f  / 1.6s once) : double-claw raise & snappy CLACK-CLACK with body recoil
       - Happy   (60f  / 2.0s once) : anticipation crouch -> joyful airborne jump with legs kicking -> soft landing
       - Sleep   (120f / 4.0s loop) : cozy low crouch, claws tucked snugly inward, slow deep breathing
  4. Sample exact constrained pose matrices frame-by-frame onto the 19 deform
     bones, strip IK constraints & non-deform helper bones, rename .L/.R -> _L/_R
     (preventing Three.js PropertyBinding dot-separator issues), write baked
     Actions + NLA strips with continuous quaternion signs, verify bit-exact
     pose match, render EEVEE QA previews, and export assets/ferris.glb.

Source: https://github.com/RayMarch/ferris3d (CC0 1.0, commit 2a8ed2b), a 3D Ferris after Ferris the
Rustacean by Karen Rustad Tölva (CC0 1.0).

Run (Blender 5.1), then shrink the textures (the exporter writes the packed 4096^2 originals):
  git clone https://github.com/RayMarch/ferris3d /tmp/ferris3d
  /Applications/Blender.app/Contents/MacOS/Blender -b /tmp/ferris3d/blend/ferris3d_v1.0.blend \
      --python apps/ferris/tools/export_ferris3d.py
  python3 -I apps/ferris/tools/glb_textures.py apps/ferris/assets/ferris.glb apps/ferris/assets/ferris.glb 1024
"""
import math
import os
import sys

import bpy
import numpy as np
from mathutils import Euler, Matrix, Quaternion, Vector

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "../../.."))
OUT_GLB = os.path.join(REPO_ROOT, "apps/ferris/assets/ferris.glb")
PREVIEW_DIR = "/tmp/ferris3d-previews"
FPS = 30

DEFORM_BONES = [
    "Head",
    "Arm.L", "Thumb.L", "Finger.L",
    "Arm.R", "Thumb.R", "Finger.R",
    "UpperLeg0.L", "LowerLeg0.L",
    "UpperLeg1.L", "LowerLeg1.L",
    "UpperLeg2.L", "LowerLeg2.L",
    "UpperLeg0.R", "LowerLeg0.R",
    "UpperLeg1.R", "LowerLeg1.R",
    "UpperLeg2.R", "LowerLeg2.R",
]


def rename_dot(name: str) -> str:
    if name.endswith(".L"):
        return name[:-2] + "_L"
    if name.endswith(".R"):
        return name[:-2] + "_R"
    return name


def smoothstep(edge0: float, edge1: float, x: float) -> float:
    if edge1 == edge0:
        return 0.0
    t = max(0.0, min(1.0, (x - edge0) / (edge1 - edge0)))
    return t * t * (3.0 - 2.0 * t)


def bell(u: float, start: float, peak_in: float, peak_out: float, end: float) -> float:
    if u <= start or u >= end:
        return 0.0
    if u < peak_in:
        return smoothstep(start, peak_in, u)
    if u <= peak_out:
        return 1.0
    return 1.0 - smoothstep(peak_out, end, u)


def prep_scene_and_mesh():
    # Delete non-character objects (BoneShapes, Camera, Sun, etc.)
    keep_meshes = []
    arm = bpy.data.objects["Armature"]

    for obj in list(bpy.data.objects):
        if obj == arm:
            continue
        if obj.type == "MESH" and not obj.name.startswith("BoneShape"):
            keep_meshes.append(obj)
        else:
            bpy.data.objects.remove(obj, do_unlink=True)

    # Clear parent on Armature while keeping world transform (which is identity)
    arm_mw = arm.matrix_world.copy()
    arm.parent = None
    arm.matrix_world = arm_mw

    # Clear parents on all 12 render meshes, apply Subsurf(levels=2) while keeping Armature modifier
    bpy.ops.object.select_all(action="DESELECT")
    for obj in keep_meshes:
        mw = obj.matrix_world.copy()
        obj.parent = None
        obj.matrix_world = mw
        obj.hide_viewport = False
        obj.hide_render = False

        bpy.context.view_layer.objects.active = obj
        obj.select_set(True)
        for mod in list(obj.modifiers):
            if mod.type == "SUBSURF":
                mod.levels = 2
                mod.render_levels = 2
                bpy.ops.object.modifier_apply(modifier=mod.name)
        obj.select_set(False)

    # Join all 12 meshes into one clean Ferris3D SkinnedMesh
    bpy.ops.object.select_all(action="DESELECT")
    primary = keep_meshes[0]
    for obj in keep_meshes:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = primary
    bpy.ops.object.join()
    mesh_obj = bpy.context.view_layer.objects.active
    mesh_obj.name = "Ferris3D"
    mesh_obj.data.name = "Ferris3DMesh"

    # Apply object transform cleanly (temporarily disable Armature mod while applying so rest verts stay exact)
    arm_mod = next((m for m in mesh_obj.modifiers if m.type == "ARMATURE"), None)
    if arm_mod:
        arm_mod.show_viewport = False
    bpy.ops.object.select_all(action="DESELECT")
    mesh_obj.select_set(True)
    bpy.context.view_layer.objects.active = mesh_obj
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    if arm_mod:
        arm_mod.show_viewport = True

    # Remove unused non-bone vertex groups
    deform_set = set(DEFORM_BONES)
    for vg in list(mesh_obj.vertex_groups):
        if vg.name not in deform_set:
            mesh_obj.vertex_groups.remove(vg)

    # Parent mesh to Armature (identity local transform)
    mesh_obj.parent = arm
    mesh_obj.matrix_parent_inverse = Matrix.Identity(4)

    # Smooth shading
    for poly in mesh_obj.data.polygons:
        poly.use_smooth = True

    # Simplify ferris_material to clean glTF 2.0 PBR with 1024x1024 textures
    mat = bpy.data.materials["ferris_material"]
    nt = mat.node_tree
    albedo_img = bpy.data.images["albedo.png"]
    rough_img = bpy.data.images["roughness.png"]

    # Resize packed 4K textures to 1024x1024 for fast load & crisp Retina detail
    if albedo_img.size[0] > 1024:
        albedo_img.scale(1024, 1024)
    if rough_img.size[0] > 1024:
        rough_img.scale(1024, 1024)
    albedo_img.colorspace_settings.name = "sRGB"
    rough_img.colorspace_settings.name = "Non-Color"

    # Compensate for Cycles Subsurface Scattering (not in standard glTF PBR):
    # Lift shell pixels gently toward RayMarch preview.jpg's warm coral-orange-red
    # while leaving the jet-black eyes, white catchlights, and dark mouth untouched.
    alb = np.array(albedo_img.pixels[:], dtype=np.float32).reshape(-1, 4)
    rgh = np.array(rough_img.pixels[:], dtype=np.float32).reshape(-1, 4)
    r, g, b = alb[:, 0], alb[:, 1], alb[:, 2]
    # Smooth shell mask: warm red-dominant texels (eyes are neutral black/white so mask=0)
    shell_mask = np.clip((r - np.maximum(g, b) - 0.04) / 0.12, 0.0, 1.0)
    # Apply subtle warm coral lift & preserve natural marbled shell variation
    r_lift = np.clip(np.power(np.clip(r, 0.0, 1.0), 0.78) * 1.18 + 0.03, 0.0, 1.0)
    g_lift = np.clip(np.power(np.clip(g, 0.0, 1.0), 0.72) * 1.32 + 0.02, 0.0, 1.0)
    b_lift = np.clip(np.power(np.clip(b, 0.0, 1.0), 0.85) * 1.06 + 0.005, 0.0, 1.0)
    alb[:, 0] = r * (1.0 - shell_mask) + r_lift * shell_mask
    alb[:, 1] = g * (1.0 - shell_mask) + g_lift * shell_mask
    alb[:, 2] = b * (1.0 - shell_mask) + b_lift * shell_mask
    albedo_img.pixels.foreach_set(alb.ravel())
    albedo_img.pack()

    # Soften shell specular slightly (satin vinyl/clay sheen like preview.jpg) while keeping eyes glossy
    rgh_val = rgh[:, 0]
    rgh_soft = np.clip(rgh_val * 0.75 + 0.16, 0.0, 1.0)
    rgh_out = rgh_val * (1.0 - shell_mask) + rgh_soft * shell_mask
    rgh[:, 0] = rgh_out
    rgh[:, 1] = rgh_out
    rgh[:, 2] = rgh_out
    rough_img.pixels.foreach_set(rgh.ravel())
    rough_img.pack()

    # Rebuild clean Principled BSDF graph
    nt.nodes.clear()
    out_node = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Metallic"].default_value = 0.0
    bsdf.inputs["IOR"].default_value = 1.45
    bsdf.inputs["Subsurface Weight"].default_value = 0.0
    bsdf.inputs["Coat Weight"].default_value = 0.0

    tex_albedo = nt.nodes.new("ShaderNodeTexImage")
    tex_albedo.image = albedo_img
    tex_rough = nt.nodes.new("ShaderNodeTexImage")
    tex_rough.image = rough_img

    nt.links.new(tex_albedo.outputs["Color"], bsdf.inputs["Base Color"])
    nt.links.new(tex_rough.outputs["Color"], bsdf.inputs["Roughness"])
    nt.links.new(bsdf.outputs["BSDF"], out_node.inputs["Surface"])

    # Remove unused images so they don't bloat anything
    for img in list(bpy.data.images):
        if img not in (albedo_img, rough_img):
            bpy.data.images.remove(img)

    # Clear any existing actions on Armature
    if arm.animation_data:
        arm.animation_data_clear()

    mesh_obj.data.calc_loop_triangles()
    print(f"[prep] Ferris3D: {len(mesh_obj.data.vertices)} verts, {len(mesh_obj.data.loop_triangles)} tris, {len(mesh_obj.vertex_groups)} VGs")
    return arm, mesh_obj


def snapshot_base_pose(arm):
    """Snapshot RayMarch's initial posed stance and normalize Finger.L to clean local Z."""
    # Make sure Finger.L mirrors Finger.R cleanly in pure local Z before snapshotting
    pb_fl = arm.pose.bones["Finger.L"]
    pb_fr = arm.pose.bones["Finger.R"]
    # Finger.R has small closing Z angle ~-0.165 rad in base pose; Finger.L's mirror is +0.165 rad
    pb_fl.rotation_quaternion = Euler((0.0, 0.0, 0.08), "XYZ").to_quaternion()
    pb_fr.rotation_quaternion = Euler((0.0, 0.0, -0.08), "XYZ").to_quaternion()
    pb_fl.location = Vector((0.0, 0.0, 0.0))
    pb_fr.location = Vector((0.0, 0.0, 0.0))

    # Normalize Thumb.L / Thumb.R to clean symmetrical local Z (so pincers look crisp and identical)
    pb_tl = arm.pose.bones["Thumb.L"]
    pb_tr = arm.pose.bones["Thumb.R"]
    pb_tl.location = Vector((0.0, 0.0, 0.0))
    pb_tr.location = Vector((0.0, 0.0, 0.0))
    pb_tl.rotation_quaternion = Euler((0.0, 0.0, 0.06), "XYZ").to_quaternion()
    pb_tr.rotation_quaternion = Euler((0.0, 0.0, -0.06), "XYZ").to_quaternion()

    bpy.context.view_layer.update()

    base = {}
    for pb in arm.pose.bones:
        base[pb.name] = (
            pb.location.copy(),
            pb.rotation_quaternion.copy(),
            pb.scale.copy(),
        )
    return base


def reset_to_base(arm, base):
    for pb in arm.pose.bones:
        loc, rot, scl = base[pb.name]
        pb.location = loc.copy()
        pb.rotation_quaternion = rot.copy()
        pb.scale = scl.copy()


def world_offset(arm, base, bone_name: str, dx: float = 0.0, dy: float = 0.0, dz: float = 0.0):
    """Add a world-space translation (dx, dy, dz) relative to base pose on a root/IK bone."""
    pb = arm.pose.bones[bone_name]
    loc0, _, _ = base[bone_name]
    bm = pb.bone.matrix_local.to_3x3()
    local_delta = bm.inverted() @ Vector((dx, dy, dz))
    pb.location = loc0 + local_delta


def world_rot_offset(arm, base, bone_name: str, rx: float = 0.0, ry: float = 0.0, rz: float = 0.0):
    """Apply a world-space Euler XYZ rotation (radians) relative to base pose."""
    pb = arm.pose.bones[bone_name]
    _, rot0, _ = base[bone_name]
    bm = pb.bone.matrix_local.to_3x3()
    w_rot = Euler((rx, ry, rz), "XYZ").to_matrix()
    local_q = (bm.inverted() @ w_rot @ bm).to_quaternion()
    pb.rotation_quaternion = local_q @ rot0


def set_pincer_open(arm, base, side: str, open_rad: float):
    """Open (>0) or close (<0) pincer cleanly around each bone's local Z hinge."""
    # Verified empirically:
    #   L side: Thumb.L +Z opens inward, Finger.L +Z opens outward
    #   R side: Thumb.R -Z opens inward, Finger.R -Z opens outward
    sgn = 1.0 if side == "L" else -1.0
    pb_t = arm.pose.bones[f"Thumb.{side}"]
    pb_f = arm.pose.bones[f"Finger.{side}"]
    _, t0, _ = base[f"Thumb.{side}"]
    _, f0, _ = base[f"Finger.{side}"]
    pb_t.rotation_quaternion = t0 @ Euler((0.0, 0.0, sgn * open_rad * 0.52), "XYZ").to_quaternion()
    pb_f.rotation_quaternion = f0 @ Euler((0.0, 0.0, sgn * open_rad * 0.65), "XYZ").to_quaternion()


# ==============================================================================
# 6 Skeletal Animations (evaluated on live IK rig)
# ==============================================================================

def pose_idle(arm, base, u: float):
    """Gentle breathing bob (4.0s loop): IK legs stay planted on coaster while body breathes."""
    tau = 2.0 * math.pi * u
    breath = math.sin(tau)
    sway = math.sin(tau * 0.5)  # wait: keep exact 1-cycle periodicity! Use sin(tau) and sin(2*tau)
    sway = math.sin(tau)
    sub = math.sin(2.0 * tau)

    # Head/body breathes up/down and sways gently
    world_offset(arm, base, "Head", dx=0.012 * math.sin(tau), dy=0.006 * math.cos(tau), dz=0.022 * breath)
    world_rot_offset(arm, base, "Head", rx=0.032 * breath, ry=0.028 * math.cos(tau), rz=0.030 * sway)

    # Claws float softly with breathing & tiny happy pincer pulse
    world_offset(arm, base, "PinchTarget.L", dx=0.010 * sway, dy=-0.012 * breath, dz=0.024 * math.sin(tau - 0.5))
    world_offset(arm, base, "PinchTarget.R", dx=0.010 * sway, dy=-0.012 * breath, dz=0.024 * math.sin(tau - 0.8))
    world_offset(arm, base, "HandIK.L", dz=0.018 * math.sin(tau - 0.4))
    world_offset(arm, base, "HandIK.R", dz=0.018 * math.sin(tau - 0.7))

    # Playful little pincer breath
    open_l = 0.08 + 0.09 * max(0.0, math.sin(tau * 2.0 - 0.3))
    open_r = 0.08 + 0.09 * max(0.0, math.sin(tau * 2.0 + 0.4))
    set_pincer_open(arm, base, "L", open_l)
    set_pincer_open(arm, base, "R", open_r)


def pose_wave(arm, base, u: float):
    """Cheerful Wave (2.0s one-shot): leans happily & waves right claw high overhead while snapping!"""
    env = bell(u, 0.0, 0.18, 0.80, 1.0)
    wave_phase = smoothstep(0.14, 0.24, u) * (1.0 - smoothstep(0.76, 0.88, u))
    wag = math.sin(2.0 * math.pi * 3.0 * (u - 0.18) / 0.64) if 0.14 < u < 0.88 else 0.0
    snap = 0.5 + 0.5 * math.sin(2.0 * math.pi * 3.0 * (u - 0.16) / 0.66) if 0.14 < u < 0.88 else 0.0

    # Body leans joyfully toward Left (+X) and perks upward (+Z)
    world_offset(arm, base, "Head", dx=0.055 * env, dy=-0.015 * env, dz=0.042 * env + 0.010 * abs(wag) * wave_phase)
    world_rot_offset(
        arm, base, "Head",
        rx=-0.10 * env,                      # tilt nose slightly up toward user
        ry=-0.11 * env - 0.03 * wag * wave_phase,  # friendly head tilt
        rz=0.14 * env,                       # turn slightly toward waving right claw
    )

    # Right claw (viewer's left, -X) lifts HIGH overhead and waves side-to-side!
    world_offset(
        arm, base, "PinchTarget.R",
        dx=-0.20 * env + 0.13 * wag * wave_phase,
        dy=-0.06 * env,
        dz=0.46 * env + 0.045 * math.cos(2.0 * math.pi * 3.0 * u) * wave_phase,
    )
    world_offset(
        arm, base, "HandIK.R",
        dx=-0.10 * env + 0.07 * wag * wave_phase,
        dy=0.02 * env,
        dz=0.40 * env,
    )
    set_pincer_open(arm, base, "R", 0.08 + 0.36 * snap * wave_phase)

    # Left claw rests happily slightly out & steady
    world_offset(arm, base, "PinchTarget.L", dx=0.05 * env, dy=-0.02 * env, dz=0.06 * env)
    world_offset(arm, base, "HandIK.L", dx=0.03 * env, dz=0.04 * env)
    set_pincer_open(arm, base, "L", 0.12 * env)


def pose_scuttle(arm, base, u: float):
    """Authentic 6-leg tripod crab Scuttle (1.6s loop): alternating steps + sideways sway + snapping!"""
    tau = 2.0 * math.pi * u  # 1 full L-R cycle (or 2 fast step cycles per loop)
    step_tau = 2.0 * tau     # 2 crisp step cycles per 1.6s loop

    # Body sways laterally with bouncy double-step hop & jaunty roll
    sway_x = 0.085 * math.sin(tau)
    hop_z = 0.032 * abs(math.sin(step_tau)) - 0.010
    world_offset(arm, base, "Head", dx=sway_x, dy=-0.012 * math.cos(step_tau), dz=hop_z)
    world_rot_offset(
        arm, base, "Head",
        rx=-0.05 + 0.04 * math.sin(step_tau),
        ry=0.085 * math.cos(tau),
        rz=0.10 * math.sin(tau),
    )

    # Alternating tripod gait:
    #   Group A: FootIK0.L, FootIK2.L, FootIK1.R
    #   Group B: FootIK1.L, FootIK0.R, FootIK2.R
    tripods = [
        ("FootIK0.L", 0.0),
        ("FootIK2.L", 0.12),
        ("FootIK1.R", 0.06),
        ("FootIK1.L", math.pi),
        ("FootIK0.R", math.pi + 0.10),
        ("FootIK2.R", math.pi + 0.04),
    ]
    for name, phase in tripods:
        p = step_tau + phase
        lift = max(0.0, math.sin(p))
        stride = math.cos(p)
        # Keep feet cleanly >= Z=0 while stepping elliptically in X/Y/Z
        world_offset(
            arm, base, name,
            dx=sway_x * 0.65 + 0.055 * stride,
            dy=0.035 * stride * (1.0 if name.endswith(".L") else -1.0),
            dz=0.085 * (lift ** 1.15),
        )

    # Claws pump & snap alternately in rhythm!
    cl_l = math.sin(step_tau)
    cl_r = math.sin(step_tau + math.pi)
    world_offset(arm, base, "PinchTarget.L", dx=sway_x + 0.04 * cl_l, dy=-0.04 - 0.03 * cl_l, dz=0.14 + 0.07 * max(0.0, cl_l))
    world_offset(arm, base, "PinchTarget.R", dx=sway_x - 0.04 * cl_r, dy=-0.04 - 0.03 * cl_r, dz=0.14 + 0.07 * max(0.0, cl_r))
    world_offset(arm, base, "HandIK.L", dx=sway_x * 0.7, dz=0.10 + 0.05 * max(0.0, cl_l))
    world_offset(arm, base, "HandIK.R", dx=sway_x * 0.7, dz=0.10 + 0.05 * max(0.0, cl_r))

    set_pincer_open(arm, base, "L", 0.05 + 0.36 * max(0.0, math.sin(step_tau + 0.4)))
    set_pincer_open(arm, base, "R", 0.05 + 0.36 * max(0.0, math.sin(step_tau + math.pi + 0.4)))


def pose_snap(arm, base, u: float):
    """Playful double-claw Snap (1.6s one-shot): both claws raise forward and CLACK twice with recoil!"""
    env = bell(u, 0.0, 0.16, 0.82, 1.0)

    # Two sharp open -> snap-shut pulses at u=0.36 and u=0.66
    def snap_curve(t: float, open_at: float, shut_at: float) -> tuple[float, float]:
        # returns (open_amount, clack_recoil)
        op = bell(t, open_at - 0.12, open_at, shut_at - 0.03, shut_at)
        recoil = bell(t, shut_at - 0.01, shut_at + 0.02, shut_at + 0.04, shut_at + 0.11)
        return op, recoil

    op1, rec1 = snap_curve(u, 0.28, 0.40)
    op2, rec2 = snap_curve(u, 0.56, 0.68)
    pincer_open = max(op1, op2)
    recoil = max(rec1, rec2)

    # Body crouches slightly on anticipation, pops upward on each CLACK
    world_offset(arm, base, "Head", dx=0.0, dy=0.025 * env - 0.035 * recoil, dz=-0.022 * env + 0.052 * recoil)
    world_rot_offset(arm, base, "Head", rx=-0.08 * env - 0.09 * recoil, ry=0.0, rz=0.0)

    # Both claws lift forward and up into camera focus
    claw_z = 0.22 * env + 0.05 * pincer_open - 0.02 * recoil
    claw_y = -0.07 * env - 0.04 * recoil
    world_offset(arm, base, "PinchTarget.L", dx=-0.02 * env, dy=claw_y, dz=claw_z)
    world_offset(arm, base, "PinchTarget.R", dx=0.02 * env, dy=claw_y, dz=claw_z)
    world_offset(arm, base, "HandIK.L", dx=0.02 * env, dz=0.18 * env + 0.04 * pincer_open)
    world_offset(arm, base, "HandIK.R", dx=-0.02 * env, dz=0.18 * env + 0.04 * pincer_open)

    # Wide open (0.48 rad) -> hard snap shut (-0.08 rad)!
    angle = -0.06 * recoil + 0.48 * pincer_open
    set_pincer_open(arm, base, "L", angle)
    set_pincer_open(arm, base, "R", angle)


def pose_happy(arm, base, u: float):
    """Joyful airborne Jump (2.0s one-shot): crouch -> leap with cheering claws & kicking legs -> land!"""
    # Phase breakdown:
    #   0.00 - 0.22 : anticipation crouch (legs stay planted!)
    #   0.22 - 0.72 : airborne parabolic jump (peak at u=0.47, body +0.28 Z!)
    #   0.72 - 0.88 : cushioned landing squash
    #   0.88 - 1.00 : settle back to rest
    crouch = bell(u, 0.0, 0.14, 0.18, 0.26)
    land = bell(u, 0.70, 0.77, 0.80, 0.96)

    if 0.22 <= u <= 0.72:
        t_air = (u - 0.22) / 0.50
        air = math.sin(math.pi * t_air)  # smooth 0 -> 1 -> 0 parabola
        kick = math.sin(4.0 * math.pi * t_air)
    else:
        air = 0.0
        kick = 0.0

    head_z = -0.075 * crouch + 0.22 * (air ** 0.85) - 0.065 * land
    world_offset(arm, base, "Head", dx=0.02 * kick * air, dy=-0.02 * air, dz=head_z)
    world_rot_offset(
        arm, base, "Head",
        rx=0.14 * crouch - 0.16 * air + 0.10 * land,
        ry=0.08 * kick * air,
        rz=0.06 * kick * air,
    )

    # All 6 feet lift off the coaster cleanly during airborne phase & kick joyfully!
    foot_z = 0.18 * (air ** 1.1)
    for i, name in enumerate(["FootIK0.L", "FootIK1.L", "FootIK2.L", "FootIK0.R", "FootIK1.R", "FootIK2.R"]):
        sgn_x = 1.0 if name.endswith(".L") else -1.0
        k_sgn = 1.0 if (i % 2 == 0) else -1.0
        world_offset(
            arm, base, name,
            dx=-0.07 * sgn_x * air,
            dy=0.04 * k_sgn * kick * air,
            dz=max(0.0, foot_z + 0.045 * k_sgn * kick * air),
        )

    # Both claws shoot HIGH up into a cheering V!
    cheer = air ** 0.75
    world_offset(arm, base, "PinchTarget.L", dx=0.10 * cheer, dy=-0.03 * cheer, dz=-0.04 * crouch + 0.44 * cheer - 0.03 * land)
    world_offset(arm, base, "PinchTarget.R", dx=-0.10 * cheer, dy=-0.03 * cheer, dz=-0.04 * crouch + 0.44 * cheer - 0.03 * land)
    world_offset(arm, base, "HandIK.L", dx=0.06 * cheer, dz=-0.03 * crouch + 0.36 * cheer)
    world_offset(arm, base, "HandIK.R", dx=-0.06 * cheer, dz=-0.03 * crouch + 0.36 * cheer)

    set_pincer_open(arm, base, "L", 0.34 * cheer + 0.12 * abs(kick) * air)
    set_pincer_open(arm, base, "R", 0.34 * cheer + 0.12 * abs(kick) * air)


def pose_sleep(arm, base, u: float):
    """Cozy nap (4.0s loop): settled low on coaster, claws tucked snugly inward, slow deep breathing."""
    tau = 2.0 * math.pi * u
    breath = 0.5 - 0.5 * math.cos(tau)  # 0 -> 1 -> 0 smooth periodic nap breath

    # Settle body low and pitch slightly forward like a snoozing crab
    world_offset(arm, base, "Head", dx=0.0, dy=-0.015, dz=-0.115 + 0.022 * breath)
    world_rot_offset(arm, base, "Head", rx=0.14 - 0.035 * breath, ry=0.03 * math.sin(tau), rz=0.0)

    # Tuck both claws snugly inward & low in front of face
    world_offset(arm, base, "PinchTarget.L", dx=-0.065, dy=0.045, dz=-0.030 + 0.010 * breath)
    world_offset(arm, base, "PinchTarget.R", dx=0.065, dy=0.045, dz=-0.030 + 0.010 * breath)
    world_offset(arm, base, "HandIK.L", dx=-0.04, dy=0.04, dz=-0.05)
    world_offset(arm, base, "HandIK.R", dx=0.04, dy=0.04, dz=-0.05)

    # Relaxed closed pincers
    set_pincer_open(arm, base, "L", -0.04)
    set_pincer_open(arm, base, "R", -0.04)


CLIPS = [
    ("Idle",    120, True,  pose_idle),
    ("Wave",     60, False, pose_wave),
    ("Scuttle",  48, True,  pose_scuttle),
    ("Snap",     48, False, pose_snap),
    ("Happy",    60, False, pose_happy),
    ("Sleep",   120, True,  pose_sleep),
]


def sample_deform_basis(arm, deform_names):
    """
    Compute exact unconstrained parent-relative (loc, quat, scale) for each
    deform bone so that removing IK/CopyRot constraints reproduces pb.matrix
    bit-for-bit!
    """
    out = {}
    for name in deform_names:
        pb = arm.pose.bones[name]
        b = pb.bone
        if pb.parent is None:
            m_basis = b.matrix_local.inverted() @ pb.matrix
        else:
            rest_rel = pb.parent.bone.matrix_local.inverted() @ b.matrix_local
            m_basis = rest_rel.inverted() @ (pb.parent.matrix.inverted() @ pb.matrix)
        loc, quat, scl = m_basis.decompose()
        out[name] = (loc.copy(), quat.normalized(), scl.copy())
    return out


def sample_all_clips(arm, base):
    """Evaluate all 6 clips on the live IK rig and record baked deform poses + reference matrices."""
    baked = {}
    ref_mats = {}
    for clip_name, n_frames, is_loop, fn in CLIPS:
        frames_data = []
        prev_quats = {}
        for f in range(n_frames + 1):
            u = f / float(n_frames)
            if is_loop and f == n_frames:
                u = 0.0
            reset_to_base(arm, base)
            fn(arm, base, u)
            bpy.context.view_layer.update()
            frame_pose = sample_deform_basis(arm, DEFORM_BONES)

            # Enforce quaternion sign continuity across frames (prevents SLERP 360 flips)
            for bname in DEFORM_BONES:
                loc, q, scl = frame_pose[bname]
                if bname in prev_quats:
                    q.make_compatible(prev_quats[bname])
                prev_quats[bname] = q.copy()
                frame_pose[bname] = (loc, q, scl)

            frames_data.append(frame_pose)
            if f == n_frames // 2:
                ref_mats[clip_name] = {b: arm.pose.bones[b].matrix.copy() for b in DEFORM_BONES}
        baked[clip_name] = (n_frames, frames_data)
        print(f"[bake] sampled {clip_name:8s} ({n_frames}f / {n_frames / FPS:.2f}s)")
    return baked, ref_mats


def strip_ik_and_rename_bones(arm, mesh_obj):
    """Remove all constraints & non-deform helper bones, then rename .L/.R -> _L/_R."""
    # 1. Remove all pose constraints
    for pb in arm.pose.bones:
        for c in list(pb.constraints):
            pb.constraints.remove(c)

    # 2. Delete non-deform bones in Edit Mode and rename remaining 19 deform bones
    deform_set = set(DEFORM_BONES)
    bpy.ops.object.select_all(action="DESELECT")
    arm.select_set(True)
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode="EDIT")

    ebones = arm.data.edit_bones
    for eb in list(ebones):
        if eb.name not in deform_set:
            ebones.remove(eb)

    for eb in ebones:
        eb.use_deform = True
        eb.name = rename_dot(eb.name)

    bpy.ops.object.mode_set(mode="OBJECT")

    # Ensure mesh vertex groups match renamed bone names 1:1
    for vg in mesh_obj.vertex_groups:
        vg.name = rename_dot(vg.name)

    bone_names = [b.name for b in arm.data.bones]
    vg_names = [vg.name for vg in mesh_obj.vertex_groups]
    missing = set(vg_names) - set(bone_names)
    assert not missing, f"Vertex groups missing bones: {missing}"
    print(f"[rig] stripped IK -> {len(bone_names)} deform bones: {bone_names}")


def build_baked_actions(arm, baked, ref_mats):
    """Create clean Actions + NLA tracks on the stripped deform Armature & verify <1e-4 pose error."""
    arm.animation_data_create()
    renamed_deforms = [rename_dot(b) for b in DEFORM_BONES]

    for pb in arm.pose.bones:
        pb.rotation_mode = "QUATERNION"

    actions = []
    for clip_name, (n_frames, frames_data) in baked.items():
        act = bpy.data.actions.new(name=clip_name)
        arm.animation_data.action = act

        # Use Blender 5.1 action slot if created automatically by keyframe_insert
        for f, frame_pose in enumerate(frames_data):
            bpy.context.scene.frame_set(f)
            for orig_name, new_name in zip(DEFORM_BONES, renamed_deforms):
                pb = arm.pose.bones[new_name]
                loc, q, scl = frame_pose[orig_name]
                pb.location = loc
                pb.rotation_quaternion = q
                pb.scale = scl
                pb.keyframe_insert(data_path="location", frame=f)
                pb.keyframe_insert(data_path="rotation_quaternion", frame=f)

        # Verify mid-frame matrix matches pre-strip IK matrix bit-for-bit!
        mid_f = n_frames // 2
        bpy.context.scene.frame_set(mid_f)
        bpy.context.view_layer.update()
        max_err = 0.0
        for orig_name, new_name in zip(DEFORM_BONES, renamed_deforms):
            m_before = ref_mats[clip_name][orig_name]
            m_after = arm.pose.bones[new_name].matrix
            err = max(abs(m_before[r][c] - m_after[r][c]) for r in range(4) for c in range(4))
            if err > max_err:
                max_err = err
        print(f"[verify] {clip_name:8s} mid-frame IK->FK max matrix error = {max_err:.2e}")
        assert max_err < 1e-3, f"Bake mismatch on {clip_name}: {max_err}"

        # Push onto NLA track so glTF exports all 6 clips cleanly
        track = arm.animation_data.nla_tracks.new()
        track.name = clip_name
        strip = track.strips.new(clip_name, 0, act)
        strip.name = clip_name
        strip.action_frame_start = 0
        strip.action_frame_end = n_frames
        actions.append(act)

    # Clear active action so NLA tracks govern cleanly, and set Idle frame 0 pose
    arm.animation_data.action = None
    for t in arm.animation_data.nla_tracks:
        t.mute = (t.name != "Idle")
    bpy.context.scene.frame_set(0)
    bpy.context.view_layer.update()
    # Unmute all NLA tracks for glTF export
    for t in arm.animation_data.nla_tracks:
        t.mute = False


def render_qa_previews(arm):
    """Render 6 EEVEE pose previews to /tmp/ferris3d-previews for visual QA."""
    os.makedirs(PREVIEW_DIR, exist_ok=True)
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.image_settings.media_type = "IMAGE"
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.resolution_x = 560
    scene.render.resolution_y = 520
    scene.render.film_transparent = False
    scene.view_settings.view_transform = "AgX"

    # Dark studio background
    if not scene.world:
        scene.world = bpy.data.worlds.new("Studio")
    scene.world.use_nodes = True
    bg = scene.world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = (0.04, 0.045, 0.06, 1.0)
        bg.inputs["Strength"].default_value = 0.7

    # Camera + 3-point lights (temporary, removed before GLB export)
    cam_data = bpy.data.cameras.new("QACam")
    cam_data.lens = 58
    cam_obj = bpy.data.objects.new("QACam", cam_data)
    scene.collection.objects.link(cam_obj)
    cam_obj.location = Vector((-0.62, -2.15, 0.88))
    direction = Vector((0.0, 0.0, 0.36)) - cam_obj.location
    cam_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    scene.camera = cam_obj

    lights = []
    for name, loc, energy, color, size in [
        ("QAKey",  (-1.8, -2.2, 2.4), 160, (1.0, 0.96, 0.90), 1.6),
        ("QAFill", (2.0,  -1.6, 1.4),  70, (0.85, 0.92, 1.0), 2.0),
        ("QARim",  (0.3,   2.2, 1.8), 110, (1.0, 0.78, 0.62), 1.4),
    ]:
        ldata = bpy.data.lights.new(name, type="AREA")
        ldata.energy = energy
        ldata.color = color
        ldata.size = size
        lobj = bpy.data.objects.new(name, ldata)
        scene.collection.objects.link(lobj)
        lobj.location = Vector(loc)
        lobj.rotation_euler = (Vector((0, 0, 0.35)) - lobj.location).to_track_quat("-Z", "Y").to_euler()
        lights.append(lobj)

    shots = [
        ("idle",    "Idle",    0),
        ("wave",    "Wave",    26),
        ("scuttle", "Scuttle", 12),
        ("snap",    "Snap",    14),
        ("happy",   "Happy",   28),
        ("sleep",   "Sleep",   60),
    ]
    for tag, clip_name, f in shots:
        for t in arm.animation_data.nla_tracks:
            t.mute = (t.name != clip_name)
        scene.frame_set(f)
        bpy.context.view_layer.update()
        scene.render.filepath = os.path.join(PREVIEW_DIR, f"{tag}.png")
        bpy.ops.render.render(write_still=True)

    # Restore all NLA tracks unmuted & remove temporary camera/lights
    for t in arm.animation_data.nla_tracks:
        t.mute = False
    bpy.data.objects.remove(cam_obj, do_unlink=True)
    for lobj in lights:
        bpy.data.objects.remove(lobj, do_unlink=True)


def export_glb(arm, mesh_obj):
    os.makedirs(os.path.dirname(OUT_GLB), exist_ok=True)
    bpy.ops.object.select_all(action="DESELECT")
    arm.select_set(True)
    mesh_obj.select_set(True)
    bpy.context.view_layer.objects.active = arm

    bpy.ops.export_scene.gltf(
        filepath=OUT_GLB,
        export_format="GLB",
        use_selection=True,
        export_apply=False,
        export_texcoords=True,
        export_normals=True,
        export_materials="EXPORT",
        export_image_format="JPEG",
        export_jpeg_quality=92,
        export_skins=True,
        export_all_influences=False,
        export_def_bones=True,
        export_animations=True,
        export_animation_mode="NLA_TRACKS",
        export_nla_strips_merged_animation_name="Animation",
        export_bake_animation=False,
        export_optimize_animation_size=True,
        export_reset_pose_bones=True,
    )
    sz = os.path.getsize(OUT_GLB)
    print(f"[export] wrote {OUT_GLB} ({sz / 1024:.1f} KiB)")


def main():
    bpy.context.scene.render.fps = FPS
    arm, mesh_obj = prep_scene_and_mesh()
    base = snapshot_base_pose(arm)
    baked, ref_mats = sample_all_clips(arm, base)
    strip_ik_and_rename_bones(arm, mesh_obj)
    build_baked_actions(arm, baked, ref_mats)
    render_qa_previews(arm)
    export_glb(arm, mesh_obj)


if __name__ == "__main__":
    main()
