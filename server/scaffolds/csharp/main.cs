using System;
using System.Drawing;
using System.Windows.Forms;

static class Program {
  [STAThread]
  static void Main() {
    Application.EnableVisualStyles();
    Application.Run(new Form { Text = "__NAME__", ClientSize = new Size(480, 320) });
  }
}
