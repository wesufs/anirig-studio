using System.Collections.Generic;
using System.IO;
using UnityEngine;
using UnityEngine.Rendering;

namespace AniRig
{
    /// <summary>
    /// Drop-in universal Live2D-style character controller for ANY .anirig bundle.
    /// Put a character folder (character.json + parts/*.png) inside StreamingAssets/AniRig/<characterFolder>/
    /// and call PlayMotion(...) or SetExpression(...) from your game logic.
    /// </summary>
    public class AniRigCharacter : MonoBehaviour
    {
        [Header("Character Bundle")]
        [Tooltip("Folder relative to Application.streamingAssetsPath (e.g. 'AniRig/tifa')")]
        public string streamingAssetsSubfolder = "AniRig/tifa";
        public float characterHeightUnits = 4.0f;

        [Header("Autonomous Life & Physics")]
        public bool autoLife = true;
        public bool physicsEnabled = true;
        [Range(0f, 1f)] public float breathingStrength = 0.45f;
        [Range(0f, 1.6f)] public float hairSwayStrength = 0.75f;
        [Range(-1.5f, 1.5f)] public float wind = 0f;

        private AniRigManifest _manifest;
        private float _aspect = 0.75f;
        private readonly Dictionary<string, PartRuntime> _parts = new Dictionary<string, PartRuntime>();

        private AniRigExpression _expression = AniRigExpression.Normal;
        private AniRigMotion _activeMotion = AniRigMotion.None;
        private float _motionTime;
        private float _motionDuration;
        private Vector2 _targetLook;

        private float _time;
        private float _blinkTimer = 2.2f;
        private float _blinkPhase;

        private float _headX, _headY, _headZ;
        private float _bodyX, _bodyY, _bodyZ;
        private float _gazeX, _gazeY;
        private float _eyeL = 1f, _eyeR = 1f;
        private float _brow, _mouthOpen, _blush = 0.14f;
        private string _mouthMode = "closed";

        private float _hairFrontX, _hairFrontV;
        private float _hairBackX, _hairBackV;
        private float _hopY, _hopV;

        private float _armLSh, _armLEl, _armRSh, _armREl;
        private float _targetArmLSh, _targetArmLEl, _targetArmRSh, _targetArmREl;
        private bool _armWave;
        private bool _danceMode;
        private float _hipSwayX, _hipTiltDeg, _hipBounceY;
        private float _danceArmL, _danceArmR;

        private class PartRuntime
        {
            public AniRigLayerDef Def;
            public Mesh Mesh;
            public Material Material;
            public Vector3[] RestVerts;
            public Vector3[] CurVerts;
            public MeshRenderer Renderer;
        }

        private void Start()
        {
            string folder = Path.Combine(Application.streamingAssetsPath, streamingAssetsSubfolder);
            LoadFromDirectory(folder);
        }

        public void SetLookAt(Vector2 normalizedTarget)
        {
            _targetLook = new Vector2(Mathf.Clamp(normalizedTarget.x, -1f, 1f), Mathf.Clamp(normalizedTarget.y, -1f, 1f));
        }

        public void SetExpression(AniRigExpression expr) => _expression = expr;

        public void SetArmPose(string poseName)
        {
            _armWave = false;
            switch (poseName)
            {
                case "wave":    _targetArmLSh = 82f;  _targetArmLEl = 46f;  _targetArmRSh = 8f;   _targetArmREl = 10f;  _armWave = true; break;
                case "guard":   _targetArmLSh = 48f;  _targetArmLEl = 92f;  _targetArmRSh = 58f;  _targetArmREl = 96f;  break;
                case "cheer":   _targetArmLSh = 102f; _targetArmLEl = 24f;  _targetArmRSh = 102f; _targetArmREl = 24f;  break;
                case "hip":     _targetArmLSh = 26f;  _targetArmLEl = -32f; _targetArmRSh = 26f;  _targetArmREl = -32f; break;
                default:        _targetArmLSh = 0f;   _targetArmLEl = 0f;   _targetArmRSh = 0f;   _targetArmREl = 0f;   break;
            }
        }

        public void SetArmAngles(float lShoulderDeg, float lElbowDeg, float rShoulderDeg, float rElbowDeg)
        {
            _armWave = false;
            _targetArmLSh = lShoulderDeg;
            _targetArmLEl = lElbowDeg;
            _targetArmRSh = rShoulderDeg;
            _targetArmREl = rElbowDeg;
        }

        public void SetDanceMode(bool enabled) => _danceMode = enabled;

        public void PlayMotion(AniRigMotion motion)
        {
            _activeMotion = motion;
            _motionTime = 0f;
            _motionDuration = motion switch
            {
                AniRigMotion.Attack => 0.95f,
                AniRigMotion.Hit => 0.75f,
                AniRigMotion.Victory => 2.0f,
                AniRigMotion.Talk => 2.8f,
                AniRigMotion.Wind => 3.0f,
                AniRigMotion.HeadTilt => 1.6f,
                AniRigMotion.Nod => 1.1f,
                _ => 0.85f
            };
        }

        public void LoadFromDirectory(string directoryPath)
        {
            string manifestPath = Path.Combine(directoryPath, "character.json");
            if (!File.Exists(manifestPath))
            {
                Debug.LogError($"[AniRig] character.json not found at: {manifestPath}");
                return;
            }

            _manifest = JsonUtility.FromJson<AniRigManifest>(File.ReadAllText(manifestPath));
            _aspect = (float)_manifest.canvasW / Mathf.Max(1, _manifest.canvasH);
            Shader shader = Shader.Find("AniRig/Part");
            if (shader == null) shader = Shader.Find("Unlit/Transparent");

            int queueBase = 3000;
            for (int idx = 0; idx < _manifest.layers.Length; idx++)
            {
                AniRigLayerDef layer = _manifest.layers[idx];
                string pngPath = Path.Combine(directoryPath, layer.file);
                if (!File.Exists(pngPath)) continue;

                Texture2D tex = new Texture2D(2, 2, TextureFormat.RGBA32, false);
                tex.LoadImage(File.ReadAllBytes(pngPath));
                tex.wrapMode = TextureWrapMode.Clamp;

                GameObject go = new GameObject(layer.id);
                go.transform.SetParent(transform, false);
                go.transform.localPosition = new Vector3(0, 0, -idx * 0.002f);

                MeshFilter mf = go.AddComponent<MeshFilter>();
                MeshRenderer mr = go.AddComponent<MeshRenderer>();

                Mesh mesh = BuildGridMesh(layer.cols, layer.rows, layer.bbox, out Vector3[] restVerts);
                mf.sharedMesh = mesh;

                Material mat = new Material(shader);
                mat.mainTexture = tex;
                mat.renderQueue = queueBase + idx;

                if (layer.id == "eye_left_sclera" || layer.id == "eye_right_sclera")
                {
                    mat.SetInt("_StencilRef", layer.id == "eye_left_sclera" ? 1 : 2);
                    mat.SetInt("_StencilComp", (int)CompareFunction.Always);
                    mat.SetInt("_StencilPass", (int)StencilOp.Replace);
                }
                else if (layer.id == "eye_left_iris" || layer.id == "eye_right_iris")
                {
                    mat.SetInt("_StencilRef", layer.id == "eye_left_iris" ? 1 : 2);
                    mat.SetInt("_StencilComp", (int)CompareFunction.Equal);
                    mat.SetInt("_StencilPass", (int)StencilOp.Keep);
                }

                if (layer.role == "face_base" && _manifest.blushUV != null)
                {
                    mat.SetVector("_BlushL", new Vector4(_manifest.blushUV.left[0], 1f - _manifest.blushUV.left[1], 0, 0));
                    mat.SetVector("_BlushR", new Vector4(_manifest.blushUV.right[0], 1f - _manifest.blushUV.right[1], 0, 0));
                    mat.SetVector("_BlushRad", new Vector4(_manifest.blushUV.radius[0], _manifest.blushUV.radius[1], 0, 0));
                }

                mr.sharedMaterial = mat;
                _parts[layer.id] = new PartRuntime
                {
                    Def = layer,
                    Mesh = mesh,
                    Material = mat,
                    RestVerts = restVerts,
                    CurVerts = (Vector3[])restVerts.Clone(),
                    Renderer = mr
                };
            }
        }

        private Mesh BuildGridMesh(int cols, int rows, float[] bbox, out Vector3[] restVerts)
        {
            float halfH = characterHeightUnits * 0.5f;
            int count = (cols + 1) * (rows + 1);
            restVerts = new Vector3[count];
            Vector2[] uvs = new Vector2[count];

            int k = 0;
            for (int r = 0; r <= rows; r++)
            {
                float v = (float)r / rows;
                float ny = Mathf.Lerp(bbox[1], bbox[3], v);
                float cy = (1f - ny * 2f) * halfH;
                for (int c = 0; c <= cols; c++)
                {
                    float u = (float)c / cols;
                    float nx = Mathf.Lerp(bbox[0], bbox[2], u);
                    float cx = (nx * 2f - 1f) * _aspect * halfH;
                    restVerts[k] = new Vector3(cx, cy, 0f);
                    uvs[k] = new Vector2(u, 1f - v);
                    k++;
                }
            }

            int[] tris = new int[cols * rows * 6];
            int t = 0;
            for (int r = 0; r < rows; r++)
            {
                for (int c = 0; c < cols; c++)
                {
                    int a = r * (cols + 1) + c;
                    int b = a + 1;
                    int d = a + (cols + 1);
                    int e = d + 1;
                    tris[t++] = a; tris[t++] = b; tris[t++] = d;
                    tris[t++] = b; tris[t++] = e; tris[t++] = d;
                }
            }

            Mesh mesh = new Mesh();
            mesh.vertices = restVerts;
            mesh.uv = uvs;
            mesh.triangles = tris;
            mesh.RecalculateBounds();
            return mesh;
        }

        private Vector2 ToLocal(float[] normPt)
        {
            float halfH = characterHeightUnits * 0.5f;
            return new Vector2((normPt[0] * 2f - 1f) * _aspect * halfH, (1f - normPt[1] * 2f) * halfH);
        }

        private static void StepSpring(ref float x, ref float v, float target, float k, float d, float dt)
        {
            float f = (target - x) * k - v * d;
            v += f * dt;
            x += v * dt;
        }

        private void Update()
        {
            if (_manifest == null) return;
            float dt = Mathf.Min(Time.deltaTime, 0.05f);
            _time += dt;

            float targetHeadX = _targetLook.x * 22f;
            float targetHeadY = _targetLook.y * 16f;
            float targetHeadZ = -_targetLook.x * 6.5f;
            float targetBodyX = _targetLook.x * 7.5f;
            float targetBodyY = 0f;
            float targetBodyZ = -_targetLook.x * 3.0f;

            float targetEyeL = 1f, targetEyeR = 1f, targetBrow = 0f, targetMouthOpen = 0f, targetBlush = 0.14f;
            string wantMouth = "closed";
            float armLSh = _targetArmLSh;
            float armLEl = _targetArmLEl;
            float armRSh = _targetArmRSh;
            float armREl = _targetArmREl;
            if (_armWave)
            {
                armLEl += Mathf.Sin(_time * 7.2f) * 18f;
                armLSh += Mathf.Sin(_time * 3.6f) * 5f;
            }

            switch (_expression)
            {
                case AniRigExpression.Happy: targetEyeL = 0f; targetEyeR = 0f; targetBrow = 0.35f; wantMouth = "open"; targetMouthOpen = 0.7f; targetBlush = 0.32f; break;
                case AniRigExpression.Battle: targetEyeL = 0.88f; targetEyeR = 0.88f; targetBrow = -0.65f; wantMouth = "pout"; targetBlush = 0.05f; break;
                case AniRigExpression.Blush: targetBlush = 0.85f; targetBrow = 0.2f; break;
                case AniRigExpression.Wink: targetEyeR = 0f; wantMouth = "open"; targetMouthOpen = 0.55f; targetBlush = 0.28f; break;
                case AniRigExpression.Pout: targetBrow = -0.45f; wantMouth = "pout"; targetBlush = 0.40f; break;
                case AniRigExpression.Surprised: targetBrow = 0.85f; wantMouth = "surprised"; targetMouthOpen = 0.85f; break;
                case AniRigExpression.Sleepy: targetEyeL = 0.28f; targetEyeR = 0.28f; targetBrow = -0.2f; break;
            }

            if (autoLife)
            {
                float breath = Mathf.Sin(_time * 2.1f) * breathingStrength;
                targetBodyY += breath * 0.018f * characterHeightUnits * 0.5f;
                targetHeadY += breath * 1.4f;
                targetHeadZ += Mathf.Sin(_time * 0.95f) * 1.6f;
                armLSh += breath * 2.8f;
                armRSh += breath * 2.8f;

                _blinkTimer -= dt;
                if (_blinkTimer <= 0f)
                {
                    _blinkPhase += dt * 8.5f;
                    float b = Mathf.Sin(Mathf.Min(_blinkPhase, Mathf.PI));
                    targetEyeL *= (1f - b);
                    targetEyeR *= (1f - b);
                    if (_blinkPhase >= Mathf.PI)
                    {
                        _blinkPhase = 0f;
                        _blinkTimer = Random.Range(2.4f, 5.0f);
                    }
                }
            }

            float hopImpulse = 0f;
            float windBoost = 0f;
            float targetHipSwayX = 0f, targetHipTilt = 0f, targetHipBounceY = 0f;
            float targetDanceArmL = 0f, targetDanceArmR = 0f;
            bool isDancing = _danceMode || _activeMotion == AniRigMotion.Dance;
            if (isDancing)
            {
                float phi = _time * 6.25f;
                float sway = Mathf.Sin(phi);
                float bounce = Mathf.Abs(Mathf.Sin(phi));
                float bounce2 = Mathf.Cos(phi * 2f);
                float halfH = characterHeightUnits * 0.5f;

                targetHipSwayX = sway * 0.105f * halfH;
                targetHipTilt = sway * 11.5f;
                targetHipBounceY = -bounce * 0.028f * halfH;

                targetBodyZ += -sway * 9.5f;
                targetBodyX += -sway * 10.5f;
                targetBodyY += -bounce * 0.036f * halfH;
                targetHeadZ += sway * 10.5f;
                targetHeadX += sway * 8.5f;
                targetHeadY += -bounce2 * 5.5f;

                targetDanceArmL = sway * 3.8f + bounce * 2.2f;
                targetDanceArmR = -sway * 3.8f + bounce * 2.2f;
                windBoost += -Mathf.Cos(phi) * 1.15f;
                if (_expression == AniRigExpression.Normal)
                {
                    wantMouth = "open";
                    targetMouthOpen = 0.45f + 0.35f * bounce;
                    targetBrow = 0.25f + 0.15f * bounce;
                }
            }
            if (_activeMotion != AniRigMotion.None)
            {
                _motionTime += dt;
                float p = Mathf.Clamp01(_motionTime / Mathf.Max(0.01f, _motionDuration));
                float env = Mathf.Sin(p * Mathf.PI);
                switch (_activeMotion)
                {
                    case AniRigMotion.Attack:
                        float lunge = p < 0.35f ? -Mathf.Sin((p / 0.35f) * Mathf.PI) * 0.5f : Mathf.Sin(((p - 0.35f) / 0.65f) * Mathf.PI);
                        targetBodyX += lunge * 16f;
                        targetBodyZ -= lunge * 11f;
                        targetHeadX += lunge * 20f;
                        hopImpulse = lunge * 0.11f;
                        targetBrow = -0.8f;
                        wantMouth = "open";
                        targetMouthOpen = (p > 0.3f && p < 0.78f) ? 0.9f : 0f;
                        windBoost = Mathf.Abs(lunge) * 1.4f;
                        armRSh += lunge * 68f;
                        armREl += Mathf.Max(0f, lunge) * 48f;
                        armLSh += Mathf.Abs(lunge) * 26f;
                        armLEl += Mathf.Abs(lunge) * 58f;
                        break;
                    case AniRigMotion.Hit:
                        float shake = Mathf.Sin(p * Mathf.PI * 8f) * (1f - p);
                        targetBodyX -= env * 14f - shake * 6f;
                        targetBodyZ += env * 12f;
                        targetHeadX -= env * 18f;
                        targetEyeL = 0f; targetEyeR = 0f;
                        wantMouth = "surprised";
                        targetMouthOpen = env;
                        armLSh += env * 42f;
                        armRSh += env * 42f;
                        armLEl -= env * 14f;
                        armREl -= env * 14f;
                        break;
                    case AniRigMotion.Victory:
                        float vBounce = Mathf.Abs(Mathf.Sin(p * Mathf.PI * 3f)) * env;
                        hopImpulse = vBounce * 0.14f;
                        targetEyeL = 0f; targetEyeR = 0f;
                        wantMouth = "open"; targetMouthOpen = 0.75f * env;
                        armLSh += env * 96f + vBounce * 10f;
                        armRSh += env * 96f + vBounce * 10f;
                        armLEl += env * 22f;
                        armREl += env * 22f;
                        break;
                    case AniRigMotion.Talk:
                        wantMouth = "open";
                        targetMouthOpen = Mathf.Clamp01(Mathf.Abs(Mathf.Sin(_time * 13.5f)) * env * 1.3f);
                        break;
                    case AniRigMotion.Nod:
                        targetHeadY -= Mathf.Sin(p * Mathf.PI * 2f) * 18f * env;
                        break;
                    case AniRigMotion.HeadTilt:
                        targetHeadZ += env * 18f;
                        break;
                    case AniRigMotion.Wind:
                        windBoost = env * 1.8f;
                        break;
                    case AniRigMotion.Bounce:
                        hopImpulse = env * 0.15f;
                        armLSh += env * 22f;
                        armRSh += env * 22f;
                        break;
                }
                if (_motionTime >= _motionDuration) _activeMotion = AniRigMotion.None;
            }

            _headX = Mathf.Lerp(_headX, targetHeadX, dt * 10f);
            _headY = Mathf.Lerp(_headY, targetHeadY, dt * 10f);
            _headZ = Mathf.Lerp(_headZ, targetHeadZ, dt * 10f);
            _bodyX = Mathf.Lerp(_bodyX, targetBodyX, dt * 8f);
            _bodyY = Mathf.Lerp(_bodyY, targetBodyY, dt * 10f);
            _bodyZ = Mathf.Lerp(_bodyZ, targetBodyZ, dt * 8f);
            _gazeX = Mathf.Lerp(_gazeX, _targetLook.x, dt * 14f);
            _gazeY = Mathf.Lerp(_gazeY, _targetLook.y, dt * 14f);
            _eyeL = Mathf.Lerp(_eyeL, targetEyeL, dt * 22f);
            _eyeR = Mathf.Lerp(_eyeR, targetEyeR, dt * 22f);
            _brow = Mathf.Lerp(_brow, targetBrow, dt * 12f);
            _mouthOpen = Mathf.Lerp(_mouthOpen, targetMouthOpen, dt * 18f);
            _mouthMode = wantMouth;
            _blush = Mathf.Lerp(_blush, targetBlush, dt * 8f);
            _armLSh = Mathf.Lerp(_armLSh, armLSh, dt * 11f);
            _armLEl = Mathf.Lerp(_armLEl, armLEl, dt * 13f);
            _armRSh = Mathf.Lerp(_armRSh, armRSh, dt * 11f);
            _armREl = Mathf.Lerp(_armREl, armREl, dt * 13f);
            _hipSwayX = Mathf.Lerp(_hipSwayX, targetHipSwayX, dt * 14f);
            _hipTiltDeg = Mathf.Lerp(_hipTiltDeg, targetHipTilt, dt * 14f);
            _hipBounceY = Mathf.Lerp(_hipBounceY, targetHipBounceY, dt * 16f);
            _danceArmL = Mathf.Lerp(_danceArmL, targetDanceArmL, dt * 12f);
            _danceArmR = Mathf.Lerp(_danceArmR, targetDanceArmR, dt * 12f);

            float totalWind = wind + windBoost + Mathf.Sin(_time * 1.9f) * 0.12f;
            float hairTarget = (-_headZ * 0.009f - _headX * 0.0035f + totalWind * 0.065f) * hairSwayStrength;
            if (physicsEnabled)
            {
                StepSpring(ref _hairFrontX, ref _hairFrontV, hairTarget, 120f, 10f, dt);
                StepSpring(ref _hairBackX, ref _hairBackV, hairTarget * 1.45f, 85f, 8f, dt);
                StepSpring(ref _hopY, ref _hopV, hopImpulse, 180f, 12f, dt);
            }

            DeformAll();
        }

        private void DeformAll()
        {
            float halfH = characterHeightUnits * 0.5f;
            Vector2 neck = ToLocal(_manifest.anchors.neck);
            Vector2 headC = ToLocal(_manifest.anchors.headCenter);
            Vector2 waist = ToLocal(_manifest.anchors.waist);
            Vector2 eyeL = ToLocal(_manifest.anchors.eyeL);
            Vector2 eyeR = ToLocal(_manifest.anchors.eyeR);
            Vector2 mouthC = ToLocal(_manifest.anchors.mouth);
            bool hasArmL = _manifest.anchors.shoulderL != null && _manifest.anchors.shoulderL.Length >= 2;
            bool hasArmR = _manifest.anchors.shoulderR != null && _manifest.anchors.shoulderR.Length >= 2;
            Vector2 shL = hasArmL ? ToLocal(_manifest.anchors.shoulderL) : Vector2.zero;
            Vector2 elL = (_manifest.anchors.elbowL != null && _manifest.anchors.elbowL.Length >= 2) ? ToLocal(_manifest.anchors.elbowL) : shL;
            Vector2 shR = hasArmR ? ToLocal(_manifest.anchors.shoulderR) : Vector2.zero;
            Vector2 elR = (_manifest.anchors.elbowR != null && _manifest.anchors.elbowR.Length >= 2) ? ToLocal(_manifest.anchors.elbowR) : shR;

            float yaw = (_headX / 30f) * halfH;
            float pitch = (_headY / 30f) * halfH;
            float rollRad = _headZ * Mathf.Deg2Rad;
            float cosR = Mathf.Cos(rollRad), sinR = Mathf.Sin(rollRad);

            float bodyRad = _bodyZ * Mathf.Deg2Rad;
            float cosB = Mathf.Cos(bodyRad), sinB = Mathf.Sin(bodyRad);
            float bodyShiftX = _bodyX * 0.0022f * halfH;
            float bodyShiftY = _bodyY + _hopY;

            float hipRad = _hipTiltDeg * Mathf.Deg2Rad;
            float cosH = Mathf.Cos(hipRad), sinH = Mathf.Sin(hipRad);
            bool isRaisedArm = _manifest.armStyle == "raised_dance";

            Vector2 ApplyHips(float x, float y)
            {
                float dx = x - waist.x, dy = y - waist.y;
                float hw = Mathf.Clamp((y - (waist.y - 0.65f * halfH)) / (0.65f * halfH), 0.25f, 1f);
                return new Vector2(
                    waist.x + dx * cosH - dy * sinH + _hipSwayX * hw,
                    waist.y + dx * sinH + dy * cosH + (bodyShiftY * 0.55f + _hipBounceY) * hw
                );
            }

            Vector2 ApplyBody(float x, float y)
            {
                float dx = x - waist.x, dy = y - waist.y;
                float w = Mathf.Clamp01((y - waist.y + 0.65f * halfH) / (1.3f * halfH));
                float waistFollow = (1f - w * 0.62f) * _hipSwayX;
                return new Vector2(
                    waist.x + dx * cosB - dy * sinB + bodyShiftX * w + waistFollow,
                    waist.y + dx * sinB + dy * cosB + bodyShiftY * w + _hipBounceY * 0.5f
                );
            }

            Vector2 ApplyArmFK(float x, float y, Vector2 shoulder, Vector2 elbow, float shoulderDeg, float elbowDeg, float sign)
            {
                float sRad = shoulderDeg * sign * Mathf.Deg2Rad;
                float cosS = Mathf.Cos(sRad), sinS = Mathf.Sin(sRad);
                float dx1 = x - shoulder.x, dy1 = y - shoulder.y;
                float ax = shoulder.x + dx1 * cosS - dy1 * sinS;
                float ay = shoulder.y + dx1 * sinS + dy1 * cosS;

                if (Mathf.Abs(elbowDeg) > 0.01f)
                {
                    float w = Mathf.SmoothStep(0f, 1f, Mathf.InverseLerp(elbow.y + 0.08f * halfH, elbow.y - 0.11f * halfH, y));
                    if (w > 0.001f)
                    {
                        float ex0 = elbow.x - shoulder.x, ey0 = elbow.y - shoulder.y;
                        float ex = shoulder.x + ex0 * cosS - ey0 * sinS;
                        float ey = shoulder.y + ex0 * sinS + ey0 * cosS;
                        float eRad = elbowDeg * sign * w * Mathf.Deg2Rad;
                        float cosE = Mathf.Cos(eRad), sinE = Mathf.Sin(eRad);
                        float dx2 = ax - ex, dy2 = ay - ey;
                        ax = ex + dx2 * cosE - dy2 * sinE;
                        ay = ey + dx2 * sinE + dy2 * cosE;
                    }
                }
                return ApplyBody(ax, ay);
            }

            Vector2 ApplyHead(float x, float y, float depthMul)
            {
                Vector2 b = ApplyBody(x, y);
                float dx = b.x - neck.x, dy = b.y - neck.y;
                return new Vector2(
                    neck.x + dx * cosR - dy * sinR + yaw * 0.048f * depthMul,
                    neck.y + dx * sinR + dy * cosR + pitch * 0.036f * depthMul
                );
            }

            foreach (var kv in _parts)
            {
                string id = kv.Key;
                PartRuntime part = kv.Value;

                bool show = true;
                if (id == "eye_left_closed") show = _eyeL < 0.25f;
                else if (id == "eye_right_closed") show = _eyeR < 0.25f;
                else if (id.StartsWith("eye_left_")) show = _eyeL >= 0.25f;
                else if (id.StartsWith("eye_right_")) show = _eyeR >= 0.25f;
                else if (id.StartsWith("mouth_"))
                {
                    string want = (_mouthMode == "open" || _mouthOpen > 0.25f) ? "mouth_open" : $"mouth_{_mouthMode}";
                    show = id == want;
                }

                part.Renderer.enabled = show;
                if (!show) continue;

                if (part.Def.role == "face_base") part.Material.SetFloat("_Blush", _blush);

                Vector3[] rest = part.RestVerts;
                Vector3[] cur = part.CurVerts;
                for (int i = 0; i < rest.Length; i++)
                {
                    float x = rest[i].x, y = rest[i].y;
                    Vector2 p;
                    if (id == "hips_skirt") p = ApplyHips(x, y);
                    else if (id == "body") p = ApplyBody(x, y);
                    else if (id == "arm_left" && hasArmL)
                    {
                        if (isRaisedArm)
                        {
                            float rad = (_danceArmL + _armLSh * 0.14f) * Mathf.Deg2Rad;
                            float c = Mathf.Cos(rad), s = Mathf.Sin(rad);
                            float dx = x - shL.x, dy = y - shL.y;
                            p = ApplyBody(shL.x + dx * c - dy * s, shL.y + dx * s + dy * c);
                        }
                        else p = ApplyArmFK(x, y, shL, elL, _armLSh, _armLEl, 1f);
                    }
                    else if (id == "arm_right" && hasArmR)
                    {
                        if (isRaisedArm)
                        {
                            float rad = (_danceArmR - _armRSh * 0.14f) * Mathf.Deg2Rad;
                            float c = Mathf.Cos(rad), s = Mathf.Sin(rad);
                            float dx = x - shR.x, dy = y - shR.y;
                            p = ApplyBody(shR.x + dx * c - dy * s, shR.y + dx * s + dy * c);
                        }
                        else p = ApplyArmFK(x, y, shR, elR, _armRSh, _armREl, -1f);
                    }
                    else if (id == "back_hair")
                    {
                        p = ApplyHead(x, y, 0.55f);
                        p.x += _hairBackX * Mathf.Max(0f, headC.y - y) * 0.75f;
                    }
                    else if (id == "front_hair")
                    {
                        p = ApplyHead(x, y, 1.18f);
                        p.x += _hairFrontX * Mathf.Max(0f, headC.y + 0.22f * halfH - y) * 0.7f;
                    }
                    else if (id == "eye_left_iris" || id == "eye_right_iris")
                    {
                        bool isL = id == "eye_left_iris";
                        Vector2 ec = isL ? eyeL : eyeR;
                        float open = isL ? _eyeL : _eyeR;
                        float sy = ec.y + (y - ec.y) * Mathf.Max(0.15f, open);
                        p = ApplyHead(x + _gazeX * 0.022f * halfH, sy + _gazeY * 0.016f * halfH, 1.08f);
                    }
                    else if (id == "eye_left_sclera" || id == "eye_right_sclera")
                    {
                        bool isL = id == "eye_left_sclera";
                        Vector2 ec = isL ? eyeL : eyeR;
                        float open = isL ? _eyeL : _eyeR;
                        p = ApplyHead(x, ec.y + (y - ec.y) * Mathf.Max(0.08f, open), 1.06f);
                    }
                    else if (id.StartsWith("brow_"))
                    {
                        p = ApplyHead(x, y + _brow * 0.022f * halfH, 1.12f);
                    }
                    else if (id == "mouth_open")
                    {
                        float scale = 0.35f + _mouthOpen * 0.85f;
                        p = ApplyHead(x, mouthC.y + (y - mouthC.y) * scale, 1.10f);
                    }
                    else
                    {
                        p = ApplyHead(x, y, 1.0f);
                    }
                    cur[i].x = p.x;
                    cur[i].y = p.y;
                }
                part.Mesh.vertices = cur;
            }
        }
    }
}
