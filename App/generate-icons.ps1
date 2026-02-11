Add-Type -AssemblyName System.Drawing

function New-Icon {
    param([int]$size, [string]$path)
    
    $bmp = New-Object System.Drawing.Bitmap($size, $size)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = 'AntiAlias'
    
    # Background
    $bgColor = [System.Drawing.Color]::FromArgb(12, 14, 20)
    $g.Clear($bgColor)
    
    # Gradient brush
    $p1 = New-Object System.Drawing.Point(0, 0)
    $p2 = New-Object System.Drawing.Point($size, $size)
    $c1 = [System.Drawing.Color]::FromArgb(108, 99, 255)
    $c2 = [System.Drawing.Color]::FromArgb(167, 139, 250)
    $brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush($p1, $p2, $c1, $c2)
    
    # Rounded rect
    $margin = [int]($size * 0.05)
    $rSize = $size - ($margin * 2)
    $radius = [int]($size * 0.15)
    $gp = New-Object System.Drawing.Drawing2D.GraphicsPath
    
    # Top-left arc
    $gp.AddArc($margin, $margin, $radius * 2, $radius * 2, 180, 90)
    # Top-right arc
    $gp.AddArc($margin + $rSize - $radius * 2, $margin, $radius * 2, $radius * 2, 270, 90)
    # Bottom-right arc
    $gp.AddArc($margin + $rSize - $radius * 2, $margin + $rSize - $radius * 2, $radius * 2, $radius * 2, 0, 90)
    # Bottom-left arc
    $gp.AddArc($margin, $margin + $rSize - $radius * 2, $radius * 2, $radius * 2, 90, 90)
    $gp.CloseFigure()
    $g.FillPath($brush, $gp)
    
    # Draw arrows
    $penWidth = [Math]::Max(2, [int]($size * 0.025))
    $pen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(230, 255, 255, 255), $penWidth)
    $pen.StartCap = 'Round'
    $pen.EndCap = 'Round'
    
    $cx = [int]($size * 0.5)
    $cy = [int]($size * 0.5)
    $arrowSize = [int]($size * 0.15)
    
    # Up arrow (left side)
    $ax = [int]($size * 0.35)
    $g.DrawLine($pen, $ax, ($cy - $arrowSize), $ax, ($cy + $arrowSize))
    $g.DrawLine($pen, ($ax - [int]($arrowSize * 0.6)), ($cy - [int]($arrowSize * 0.3)), $ax, ($cy - $arrowSize))
    $g.DrawLine($pen, ($ax + [int]($arrowSize * 0.6)), ($cy - [int]($arrowSize * 0.3)), $ax, ($cy - $arrowSize))
    
    # Down arrow (right side)
    $bx = [int]($size * 0.65)
    $g.DrawLine($pen, $bx, ($cy - $arrowSize), $bx, ($cy + $arrowSize))
    $g.DrawLine($pen, ($bx - [int]($arrowSize * 0.6)), ($cy + [int]($arrowSize * 0.3)), $bx, ($cy + $arrowSize))
    $g.DrawLine($pen, ($bx + [int]($arrowSize * 0.6)), ($cy + [int]($arrowSize * 0.3)), $bx, ($cy + $arrowSize))
    
    $g.Dispose()
    $pen.Dispose()
    $brush.Dispose()
    $gp.Dispose()
    $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
    Write-Host "Created: $path"
}

# Create directories
New-Item -Path 'assets\icons' -ItemType Directory -Force | Out-Null
New-Item -Path 'assets\images' -ItemType Directory -Force | Out-Null

# Generate icons
New-Icon -size 192 -path 'assets\icons\icon-192.png'
New-Icon -size 512 -path 'assets\icons\icon-512.png'

# Generate logo
$logo = New-Object System.Drawing.Bitmap(600, 200)
$lg = [System.Drawing.Graphics]::FromImage($logo)
$lg.SmoothingMode = 'AntiAlias'
$lg.TextRenderingHint = 'AntiAlias'
$lg.Clear([System.Drawing.Color]::FromArgb(12, 14, 20))

$font1 = New-Object System.Drawing.Font('Segoe UI', 36, [System.Drawing.FontStyle]::Bold)
$font2 = New-Object System.Drawing.Font('Segoe UI', 14, [System.Drawing.FontStyle]::Regular)

$tBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    (New-Object System.Drawing.Point(100, 0)),
    (New-Object System.Drawing.Point(500, 0)),
    [System.Drawing.Color]::FromArgb(108, 99, 255),
    [System.Drawing.Color]::FromArgb(167, 139, 250)
)

$sf = New-Object System.Drawing.StringFormat
$sf.Alignment = 'Center'
$sf.LineAlignment = 'Center'

$rect1 = New-Object System.Drawing.RectangleF(0, 20, 600, 100)
$lg.DrawString('File Transfer', $font1, $tBrush, $rect1, $sf)

$rect2 = New-Object System.Drawing.RectangleF(0, 110, 600, 60)
$subBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(156, 163, 175))
$lg.DrawString('Peer-to-Peer  |  Zero Backend  |  Encrypted', $font2, $subBrush, $rect2, $sf)

$lg.Dispose()
$logo.Save('assets\images\logo.png', [System.Drawing.Imaging.ImageFormat]::Png)
$logo.Dispose()
Write-Host "Created: assets\images\logo.png"
Write-Host "All icons generated successfully!"
