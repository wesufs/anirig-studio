using System;
using UnityEngine;

namespace AniRig
{
    public enum AniRigExpression
    {
        Normal,
        Happy,
        Battle,
        Blush,
        Wink,
        Pout,
        Surprised,
        Sleepy
    }

    public enum AniRigMotion
    {
        None,
        Nod,
        HeadTilt,
        Talk,
        Attack,
        Hit,
        Victory,
        Wind,
        Bounce,
        Dance
    }

    [Serializable]
    public class AniRigAnchors
    {
        public float[] neck;
        public float[] headCenter;
        public float[] faceRadius;
        public float[] eyeL;
        public float[] eyeR;
        public float[] browL;
        public float[] browR;
        public float eyeLLashDrop;
        public float eyeRLashDrop;
        public float[] mouth;
        public float[] waist;
        public float[] shoulderL;
        public float[] elbowL;
        public float[] shoulderR;
        public float[] elbowR;
    }

    [Serializable]
    public class AniRigBlushUV
    {
        public float[] left;
        public float[] right;
        public float[] radius;
    }

    [Serializable]
    public class AniRigLayerDef
    {
        public string id;
        public string role;
        public string label;
        public string file;
        public int cols;
        public int rows;
        public float explodeZ;
        public float[] bbox;
        public bool hideInList;
    }

    [Serializable]
    public class AniRigManifest
    {
        public string schemaVersion;
        public string id;
        public string name;
        public int canvasW;
        public int canvasH;
        public string armStyle;
        public AniRigAnchors anchors;
        public AniRigBlushUV blushUV;
        public AniRigLayerDef[] layers;
    }
}
