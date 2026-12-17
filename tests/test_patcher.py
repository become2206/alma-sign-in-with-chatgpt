import pathlib,sys,unittest
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parents[1]))
import apply_upgrade as a
class PatcherTests(unittest.TestCase):
    def test_blobsha(self): self.assertEqual(a.blobsha(b''),'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391')
    def test_edit_and_anchor(self):
        self.assertEqual(a.patch('a\nb\nc\n',[a.e(2,2,'b','x\ny')]),'a\nx\ny\nc\n')
        with self.assertRaises(ValueError):a.patch('a\nb\nc',[a.e(2,2,'not present','x')])
    def test_overlap(self):
        with self.assertRaises(ValueError):a.patch('a\nb\nc',[a.e(1,2,'a','x'),a.e(2,3,'b','y')])
    def test_stage_ranges_disjoint(self):
        m2=[x for x in a.MAIN1 if not any(y.start<=x.start and y.end>=x.end for y in a.MAIN2)]+a.MAIN2
        for edits in (a.MAIN1,m2,a.AUTH,a.TOKEN):
            ordered=sorted(edits,key=lambda x:x.start)
            for x,y in zip(ordered,ordered[1:]): self.assertLess(x.end,y.start)
if __name__=='__main__':unittest.main()
